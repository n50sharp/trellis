// Tests for content-addressed blob storage (docs/spec/05-design.md sections 1, 3.1, 6.3).
package blob_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"trellis.dev/core/internal/blob"
)

func expectedHash(data []byte) (string, string) {
	sum := sha256.Sum256(data)
	hexStr := hex.EncodeToString(sum[:])
	return "sha256:" + hexStr, hexStr
}

func TestRoundTripSizes(t *testing.T) {
	t.Parallel()

	eightMiB := make([]byte, 8*1024*1024)
	for i := range eightMiB {
		eightMiB[i] = byte((i*31 + 17) & 0xff)
	}

	cases := []struct {
		name string
		data []byte
	}{
		{name: "0_bytes", data: []byte{}},
		{name: "1_byte", data: []byte{0x5a}},
		{name: "8_MiB", data: eightMiB},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			root := t.TempDir()
			store, err := blob.New(root)
			if err != nil {
				t.Fatalf("New(%q): %v", root, err)
			}

			wantStr, wantHex := expectedHash(tc.data)

			h, err := store.Put(bytes.NewReader(tc.data))
			if err != nil {
				t.Fatalf("Put: %v", err)
			}
			if h.String() != wantStr {
				t.Fatalf("Hash.String() = %q, want %q", h.String(), wantStr)
			}
			if h.Hex() != wantHex {
				t.Fatalf("Hash.Hex() = %q, want %q", h.Hex(), wantHex)
			}

			parsed, err := blob.ParseHash(h.String())
			if err != nil {
				t.Fatalf("ParseHash(%q): %v", h.String(), err)
			}
			if parsed != h {
				t.Fatalf("ParseHash(%q) = %q, want %q", h.String(), parsed, h)
			}

			// Verify layout <root>/sha256/<aa>/<bb>/<full hex>.
			wantPath := filepath.Join(root, "sha256", wantHex[0:2], wantHex[2:4], wantHex)
			info, err := os.Stat(wantPath)
			if err != nil {
				t.Fatalf("expected file at %q: %v", wantPath, err)
			}
			if info.Size() != int64(len(tc.data)) {
				t.Fatalf("on-disk size = %d, want %d", info.Size(), len(tc.data))
			}

			if !store.Has(h) {
				t.Fatalf("Has(%s) = false, want true", h)
			}

			sz, err := store.Size(h)
			if err != nil {
				t.Fatalf("Size(%s): %v", h, err)
			}
			if sz != int64(len(tc.data)) {
				t.Fatalf("Size(%s) = %d, want %d", h, sz, len(tc.data))
			}

			rc, err := store.Get(h)
			if err != nil {
				t.Fatalf("Get(%s): %v", h, err)
			}
			defer rc.Close()

			got, err := io.ReadAll(rc)
			if err != nil {
				t.Fatalf("ReadAll(Get(%s)): %v", h, err)
			}
			if !bytes.Equal(got, tc.data) {
				t.Fatalf("round-trip content mismatch: got %d bytes, want %d bytes", len(got), len(tc.data))
			}
			if err := rc.Close(); err != nil {
				t.Fatalf("Close: %v", err)
			}
		})
	}
}

func TestIdempotentPut(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	store, err := blob.New(root)
	if err != nil {
		t.Fatalf("New: %v", err)
	}

	payload := []byte("trellis content-addressed idempotent blob payload")
	h1, err := store.Put(bytes.NewReader(payload))
	if err != nil {
		t.Fatalf("first Put: %v", err)
	}

	h2, err := store.Put(bytes.NewReader(payload))
	if err != nil {
		t.Fatalf("second Put: %v", err)
	}
	if h1 != h2 {
		t.Fatalf("hashes differ: %s vs %s", h1, h2)
	}

	// Ensure no leftover temp files remain in root.
	entries, err := os.ReadDir(root)
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	for _, entry := range entries {
		if entry.Name() != "sha256" {
			t.Fatalf("unexpected file or directory in root after Put: %q", entry.Name())
		}
	}

	rc, err := store.Get(h1)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	defer rc.Close()
	got, err := io.ReadAll(rc)
	if err != nil {
		t.Fatalf("ReadAll: %v", err)
	}
	if !bytes.Equal(got, payload) {
		t.Fatalf("got %q, want %q", got, payload)
	}
}

func TestTamperedFileDetectedOnGet(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	store, err := blob.New(root)
	if err != nil {
		t.Fatalf("New: %v", err)
	}

	original := []byte("authentic blob bytes that must not be modified")
	h, err := store.Put(bytes.NewReader(original))
	if err != nil {
		t.Fatalf("Put: %v", err)
	}

	hexStr := h.Hex()
	blobPath := filepath.Join(root, "sha256", hexStr[0:2], hexStr[2:4], hexStr)

	tampered := append([]byte(nil), original...)
	tampered[0] ^= 0xff
	if err := os.WriteFile(blobPath, tampered, 0o644); err != nil {
		t.Fatalf("WriteFile tampered: %v", err)
	}

	rc, err := store.Get(h)
	if err != nil {
		t.Fatalf("Get(%s) should succeed on open and fail on read at EOF: %v", h, err)
	}
	defer rc.Close()

	_, err = io.ReadAll(rc)
	if err == nil {
		t.Fatalf("expected error at EOF when reading tampered blob, got nil")
	}
	if !errors.Is(err, blob.ErrHashMismatch) {
		t.Fatalf("expected ErrHashMismatch, got %v", err)
	}
}

func TestBadHashStringsRejected(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	store, err := blob.New(root)
	if err != nil {
		t.Fatalf("New: %v", err)
	}

	badInputs := []string{
		"",
		"sha256:",
		"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
		"sha512:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
		"SHA256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
		"sha256:E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855",
		"sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b85",
		"sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b8550",
		"sha256:g3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
		"sha256:../../etc/passwd",
		"sha256:../" + strings.Repeat("a", 61),
		"sha256:..\\" + strings.Repeat("a", 61),
		"sha256:ab/cd/" + strings.Repeat("a", 58),
		"../../etc/passwd",
		"sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\n",
		" sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
	}

	for _, input := range badInputs {
		if _, err := blob.ParseHash(input); err == nil {
			t.Errorf("ParseHash(%q) succeeded, want error", input)
		} else if !errors.Is(err, blob.ErrInvalidHash) {
			t.Errorf("ParseHash(%q) error = %v, want ErrInvalidHash", input, err)
		}

		forged := blob.Hash(input)
		if store.Has(forged) {
			t.Errorf("Has(%q) = true for invalid hash", input)
		}
		if _, err := store.Get(forged); err == nil {
			t.Errorf("Get(%q) succeeded for invalid hash", input)
		} else if !errors.Is(err, blob.ErrInvalidHash) {
			t.Errorf("Get(%q) error = %v, want ErrInvalidHash", input, err)
		}
		if _, err := store.Size(forged); err == nil {
			t.Errorf("Size(%q) succeeded for invalid hash", input)
		} else if !errors.Is(err, blob.ErrInvalidHash) {
			t.Errorf("Size(%q) error = %v, want ErrInvalidHash", input, err)
		}
	}
}

func TestConcurrentPutSameContent(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	store, err := blob.New(root)
	if err != nil {
		t.Fatalf("New: %v", err)
	}

	payload := bytes.Repeat([]byte("concurrent-blob-write-test-block-"), 32*1024) // ~1 MiB
	wantStr, _ := expectedHash(payload)

	const goroutines = 8
	start := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(goroutines)

	hashes := make([]blob.Hash, goroutines)
	errs := make([]error, goroutines)

	for i := 0; i < goroutines; i++ {
		i := i
		go func() {
			defer wg.Done()
			<-start
			hashes[i], errs[i] = store.Put(bytes.NewReader(payload))
		}()
	}

	close(start)
	wg.Wait()

	for i := 0; i < goroutines; i++ {
		if errs[i] != nil {
			t.Fatalf("goroutine %d Put failed: %v", i, errs[i])
		}
		if hashes[i].String() != wantStr {
			t.Fatalf("goroutine %d Hash = %q, want %q", i, hashes[i].String(), wantStr)
		}
	}

	rc, err := store.Get(hashes[0])
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	defer rc.Close()

	got, err := io.ReadAll(rc)
	if err != nil {
		t.Fatalf("ReadAll: %v", err)
	}
	if !bytes.Equal(got, payload) {
		t.Fatalf("stored payload mismatch after concurrent Put")
	}
}

func TestMissingBlobAndSmallReadsAndRenameOverExisting(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	store, err := blob.New(root)
	if err != nil {
		t.Fatalf("New: %v", err)
	}

	missing := blob.Sum256([]byte("non-existent-blob-content"))
	if store.Has(missing) {
		t.Fatalf("Has(%s) = true for missing blob", missing)
	}
	if _, err := store.Get(missing); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Get(missing) error = %v, want os.ErrNotExist", err)
	}
	if _, err := store.Size(missing); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Size(missing) error = %v, want os.ErrNotExist", err)
	}

	// Small 3-byte chunked reads on tampered (truncated) file must fail at EOF.
	data := []byte("0123456789abcdef0123456789abcdef")
	h, err := store.Put(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("Put: %v", err)
	}
	p, err := store.Path(h)
	if err != nil {
		t.Fatalf("Path: %v", err)
	}
	if err := os.WriteFile(p, data[:len(data)-1], 0o644); err != nil {
		t.Fatalf("WriteFile truncated: %v", err)
	}

	rc, err := store.Get(h)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	defer rc.Close()

	buf := make([]byte, 3)
	var readErr error
	for {
		_, readErr = rc.Read(buf)
		if readErr != nil {
			break
		}
	}
	if !errors.Is(readErr, blob.ErrHashMismatch) {
		t.Fatalf("chunked read on truncated blob returned %v, want ErrHashMismatch", readErr)
	}

	// Put again should repair the tampered file, and subsequent Put over a read-only
	// shard directory (where rename would fail) should succeed when content is identical.
	if _, err := store.Put(bytes.NewReader(data)); err != nil {
		t.Fatalf("Put repair: %v", err)
	}
	shardDir := filepath.Dir(p)
	if err := os.Chmod(shardDir, 0o555); err == nil {
		defer os.Chmod(shardDir, 0o755)
		if h2, err := store.Put(bytes.NewReader(data)); err != nil {
			t.Fatalf("Put with existing identical file in read-only dir failed: %v", err)
		} else if h2 != h {
			t.Fatalf("Put returned %s, want %s", h2, h)
		}
	}
}
