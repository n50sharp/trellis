// Package blob implements the content-addressed SHA-256 blob store as specified
// in docs/spec/05-design.md sections 1, 3.1, and 6.3, and
// docs/spec/03-architecture.md section 9 (K3).
package blob

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"os"
	"path/filepath"
	"strings"
)

const (
	hashPrefix   = "sha256:"
	hashHexLen   = 64
	hashTotalLen = len(hashPrefix) + hashHexLen
)

var (
	// ErrInvalidHash is returned when a hash string is not in canonical "sha256:<64 lowercase hex>" format.
	ErrInvalidHash = errors.New("blob: invalid sha256 hash")
	// ErrHashMismatch is returned at EOF by Get when a blob's bytes do not match its content address.
	ErrHashMismatch = errors.New("blob: content hash mismatch")
)

// Hash is a content-addressed SHA-256 digest formatted as "sha256:<64 lowercase hex>".
type Hash string

// ParseHash parses and validates a canonical "sha256:<64 lowercase hex>" string.
// Any other format, including uppercase hex, wrong prefix, wrong length, or path
// traversal characters, is rejected with ErrInvalidHash.
func ParseHash(s string) (Hash, error) {
	if len(s) != hashTotalLen || !strings.HasPrefix(s, hashPrefix) {
		return "", fmt.Errorf("%w: %q", ErrInvalidHash, s)
	}
	for i := len(hashPrefix); i < hashTotalLen; i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return "", fmt.Errorf("%w: %q", ErrInvalidHash, s)
		}
	}
	return Hash(s), nil
}

// Sum256 returns the canonical Hash of data.
func Sum256(data []byte) Hash {
	sum := sha256.Sum256(data)
	return Hash(hashPrefix + hex.EncodeToString(sum[:]))
}

// String returns the canonical "sha256:<hex>" representation.
func (h Hash) String() string {
	return string(h)
}

// Hex returns the 64-character lowercase hex digest without the "sha256:" prefix,
// or an empty string if h is not valid.
func (h Hash) Hex() string {
	if err := h.Validate(); err != nil {
		return ""
	}
	return string(h[len(hashPrefix):])
}

// Valid reports whether h is a valid canonical "sha256:<64 lowercase hex>" digest.
func (h Hash) Valid() bool {
	return h.Validate() == nil
}

// Validate checks that h is in canonical "sha256:<64 lowercase hex>" form.
func (h Hash) Validate() error {
	_, err := ParseHash(string(h))
	return err
}

// IsZero reports whether h is the empty Hash.
func (h Hash) IsZero() bool {
	return h == ""
}

// MarshalText implements encoding.TextMarshaler.
func (h Hash) MarshalText() ([]byte, error) {
	if err := h.Validate(); err != nil {
		return nil, err
	}
	return []byte(h), nil
}

// UnmarshalText implements encoding.TextUnmarshaler.
func (h *Hash) UnmarshalText(text []byte) error {
	parsed, err := ParseHash(string(text))
	if err != nil {
		return err
	}
	*h = parsed
	return nil
}

// Store is a content-addressed blob store on the local filesystem.
// Blobs are stored at <root>/sha256/<aa>/<bb>/<full hex>.
type Store struct {
	root string
}

// New creates or opens a blob Store rooted at root.
func New(root string) (*Store, error) {
	cleaned := filepath.Clean(strings.TrimSpace(root))
	if cleaned == "" || cleaned == "." && strings.TrimSpace(root) == "" {
		return nil, errors.New("blob: store root must not be empty")
	}
	if err := os.MkdirAll(cleaned, 0o755); err != nil {
		return nil, fmt.Errorf("blob: create root %q: %w", cleaned, err)
	}
	return &Store{root: cleaned}, nil
}

// NewStore is an alias for New.
func NewStore(root string) (*Store, error) {
	return New(root)
}

// Root returns the root directory of the store.
func (s *Store) Root() string {
	if s == nil {
		return ""
	}
	return s.root
}

// Path returns the filesystem path for the given Hash (<root>/sha256/<aa>/<bb>/<full hex>).
func (s *Store) Path(h Hash) (string, error) {
	if s == nil || s.root == "" {
		return "", errors.New("blob: store is not initialized")
	}
	parsed, err := ParseHash(string(h))
	if err != nil {
		return "", err
	}
	hexStr := string(parsed[len(hashPrefix):])
	return filepath.Join(s.root, "sha256", hexStr[0:2], hexStr[2:4], hexStr), nil
}

// Put streams r to a temporary file inside the store root, fsyncs it, and
// atomically moves it to <root>/sha256/<aa>/<bb>/<full hex>. Put is idempotent
// and safe for concurrent calls with identical content across OSes (including Windows).
func (s *Store) Put(r io.Reader) (Hash, error) {
	if s == nil || s.root == "" {
		return "", errors.New("blob: store is not initialized")
	}
	if r == nil {
		return "", errors.New("blob: nil reader")
	}
	if err := os.MkdirAll(s.root, 0o755); err != nil {
		return "", fmt.Errorf("blob: ensure root: %w", err)
	}

	tmpFile, err := os.CreateTemp(s.root, ".tmp-blob-*")
	if err != nil {
		return "", fmt.Errorf("blob: create temp file: %w", err)
	}
	tmpPath := tmpFile.Name()
	tmpClosed := false
	cleanupTmp := true
	defer func() {
		if !tmpClosed {
			_ = tmpFile.Close()
		}
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	hasher := sha256.New()
	written, err := io.Copy(io.MultiWriter(tmpFile, hasher), r)
	if err != nil {
		return "", fmt.Errorf("blob: stream to temp file: %w", err)
	}
	if err := tmpFile.Sync(); err != nil {
		return "", fmt.Errorf("blob: fsync temp file: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		return "", fmt.Errorf("blob: close temp file: %w", err)
	}
	tmpClosed = true

	hexStr := hex.EncodeToString(hasher.Sum(nil))
	h := Hash(hashPrefix + hexStr)

	targetPath, err := s.Path(h)
	if err != nil {
		return "", err
	}
	targetDir := filepath.Dir(targetPath)
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		return "", fmt.Errorf("blob: create shard dir: %w", err)
	}

	// If the target already exists with identical verified content, keep it
	// without disturbing concurrent readers (especially on Windows where
	// renaming over an open file can fail with access denied).
	if verifyExistingBlob(targetPath, h, written) == nil {
		return h, nil
	}

	if err := os.Rename(tmpPath, targetPath); err != nil {
		// On Windows or under concurrent writes, rename-over-existing may fail
		// if another writer or reader holds the destination. Treat as success
		// when the destination exists with the exact identical content.
		if verifyExistingBlob(targetPath, h, written) == nil {
			return h, nil
		}
		return "", fmt.Errorf("blob: commit %s: %w", h, err)
	}
	cleanupTmp = false
	return h, nil
}

func verifyExistingBlob(path string, expected Hash, expectedSize int64) error {
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() != expectedSize {
		return ErrHashMismatch
	}
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()

	hasher := sha256.New()
	n, err := io.Copy(hasher, f)
	if err != nil {
		return err
	}
	if n != expectedSize {
		return ErrHashMismatch
	}
	got := Hash(hashPrefix + hex.EncodeToString(hasher.Sum(nil)))
	if got != expected {
		return ErrHashMismatch
	}
	return nil
}

// Get opens the blob identified by h for reading. The returned ReadCloser
// verifies the SHA-256 digest while streaming and returns an error wrapping
// ErrHashMismatch at EOF if the on-disk bytes do not match h.
func (s *Store) Get(h Hash) (io.ReadCloser, error) {
	targetPath, err := s.Path(h)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(targetPath)
	if err != nil {
		return nil, fmt.Errorf("blob: open %s: %w", h, err)
	}
	return &verifyingReader{
		file:     f,
		hasher:   sha256.New(),
		expected: h,
	}, nil
}

// Has reports whether the blob identified by h exists in the store.
func (s *Store) Has(h Hash) bool {
	targetPath, err := s.Path(h)
	if err != nil {
		return false
	}
	info, err := os.Stat(targetPath)
	return err == nil && info.Mode().IsRegular()
}

// Size returns the size in bytes of the blob identified by h.
func (s *Store) Size(h Hash) (int64, error) {
	targetPath, err := s.Path(h)
	if err != nil {
		return 0, err
	}
	info, err := os.Stat(targetPath)
	if err != nil {
		return 0, fmt.Errorf("blob: stat %s: %w", h, err)
	}
	if !info.Mode().IsRegular() {
		return 0, fmt.Errorf("blob: %s is not a regular file", h)
	}
	return info.Size(), nil
}

type verifyingReader struct {
	file     *os.File
	hasher   hash.Hash
	expected Hash
	doneErr  error
	closed   bool
}

func (vr *verifyingReader) Read(p []byte) (int, error) {
	if vr.doneErr != nil {
		return 0, vr.doneErr
	}
	n, err := vr.file.Read(p)
	if n > 0 {
		_, _ = vr.hasher.Write(p[:n])
	}
	if err == io.EOF {
		got := Hash(hashPrefix + hex.EncodeToString(vr.hasher.Sum(nil)))
		if got != vr.expected {
			vr.doneErr = fmt.Errorf("%w: expected %s, got %s", ErrHashMismatch, vr.expected, got)
			return n, vr.doneErr
		}
		vr.doneErr = io.EOF
		return n, io.EOF
	}
	if err != nil {
		vr.doneErr = err
		return n, err
	}
	return n, nil
}

func (vr *verifyingReader) Close() error {
	if vr.closed {
		return nil
	}
	vr.closed = true
	return vr.file.Close()
}
