// Package fleetobj splits blobs into obj.chunk payloads and assembles them back on the receiver
// (specs/007-m2-join-and-trust/spec.md design decision 10, scenario 8; story E12-S07; payloads
// schema/v1/fleet/payloads/obj.chunk.json and obj.done.json). It sends nothing; fleetd carries the payloads.
package fleetobj

import (
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/errs"
)

const (
	ChunkSize  = 128 << 10 // raw bytes per chunk
	DefaultMax = 64 << 20  // largest object
	PruneAfter = 24 * time.Hour
)

// Chunk is the obj.chunk / obj.up.chunk payload; Data marshals as base64.
type Chunk struct {
	Ref   blob.Hash `json:"ref"`
	Index int       `json:"index"`
	Data  []byte    `json:"data"`
}

// Manifest is the obj.done / obj.up.done payload.
type Manifest struct {
	Ref       blob.Hash `json:"ref"`
	Size      int64     `json:"size"`
	Chunks    int       `json:"chunks"`
	ChunkSize int       `json:"chunk_size"`
}

func badRequest(format string, a ...any) error {
	return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf(format, a...))
}

func chunksFor(size int64, chunkSize int) int64 {
	return (size + int64(chunkSize) - 1) / int64(chunkSize)
}

// Split reads blob ref from store and calls emit for each chunk in index order, then returns the manifest.
// An object larger than max is refused with E_BAD_REQUEST before any chunk is emitted.
func Split(store *blob.Store, ref blob.Hash, chunkSize int, max int64, emit func(Chunk) error) (Manifest, error) {
	size, err := store.Size(ref)
	if err != nil {
		return Manifest{}, err
	}
	if chunkSize <= 0 || size > max {
		return Manifest{}, badRequest("object %s: size %d over max %d", ref, size, max)
	}
	m := Manifest{Ref: ref, Size: size, Chunks: int(chunksFor(size, chunkSize)), ChunkSize: chunkSize}
	r, err := store.Get(ref)
	if err != nil {
		return Manifest{}, err
	}
	defer r.Close()
	for i := 0; i < m.Chunks; i++ {
		buf := make([]byte, chunkSize)
		n, err := io.ReadFull(r, buf)
		if err != nil && err != io.ErrUnexpectedEOF {
			return Manifest{}, err
		}
		if err := emit(Chunk{Ref: ref, Index: i, Data: buf[:n]}); err != nil {
			return Manifest{}, err
		}
	}
	return m, nil
}

// Assembler stages incoming chunks in <state>/objects/<hex>.part, with a <hex>.part.have byte map of the
// indexes already written, so a transfer survives restarts and a redelivered chunk is a no-op.
type Assembler struct {
	dir       string
	store     *blob.Store
	ChunkSize int
	Max       int64
	mu        sync.Mutex
}

// Open prepares <stateDir>/objects and prunes staging files untouched for more than 24 h.
func Open(stateDir string, store *blob.Store) (*Assembler, error) {
	dir := filepath.Join(stateDir, "objects")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	ents, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	for _, e := range ents {
		info, err := e.Info()
		if err == nil && strings.Contains(e.Name(), ".part") && time.Since(info.ModTime()) > PruneAfter {
			_ = os.Remove(filepath.Join(dir, e.Name()))
		}
	}
	return &Assembler{dir: dir, store: store, ChunkSize: ChunkSize, Max: DefaultMax}, nil
}

func (a *Assembler) drop(part string) {
	_ = os.Remove(part)
	_ = os.Remove(part + ".have")
}

func (a *Assembler) part(ref blob.Hash) (string, error) {
	if err := ref.Validate(); err != nil {
		return "", badRequest("ref: %v", err)
	}
	return filepath.Join(a.dir, ref.Hex()+".part"), nil
}

// Add writes chunk c at offset index*ChunkSize. Index out of range or data over ChunkSize is E_BAD_REQUEST.
func (a *Assembler) Add(c Chunk) error {
	p, err := a.part(c.Ref)
	if err != nil {
		return err
	}
	if c.Index < 0 || int64(c.Index) >= chunksFor(a.Max, a.ChunkSize) {
		return badRequest("chunk index %d out of range", c.Index)
	}
	if len(c.Data) > a.ChunkSize {
		return badRequest("chunk %d: %d bytes over chunk size %d", c.Index, len(c.Data), a.ChunkSize)
	}
	if a.store.Has(c.Ref) {
		return nil
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	have, err := os.OpenFile(p+".have", os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	defer have.Close()
	mark := []byte{0}
	if n, _ := have.ReadAt(mark, int64(c.Index)); n == 1 && mark[0] == 1 {
		return nil
	}
	f, err := os.OpenFile(p, os.O_WRONLY|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	if _, err := f.WriteAt(c.Data, int64(c.Index)*int64(a.ChunkSize)); err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		return err
	}
	_, err = have.WriteAt([]byte{1}, int64(c.Index))
	return err
}

// Done checks that every chunk arrived, then the size and SHA-256 of the staged file against m.Ref, and
// commits it to the blob store. A missing chunk is E_BAD_REQUEST and keeps the part; a size or hash mismatch
// is E_BAD_SIGNATURE "bad_hash", deletes the part and stores nothing.
func (a *Assembler) Done(m Manifest) (blob.Hash, error) {
	p, err := a.part(m.Ref)
	if err != nil {
		return "", err
	}
	if m.ChunkSize != a.ChunkSize || m.Size < 0 || m.Size > a.Max || int64(m.Chunks) != chunksFor(m.Size, a.ChunkSize) {
		return "", badRequest("manifest %+v does not fit chunk size %d, max %d", m, a.ChunkSize, a.Max)
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.store.Has(m.Ref) { // redelivered obj.done after commit
		a.drop(p)
		return m.Ref, nil
	}
	have, _ := os.ReadFile(p + ".have")
	for i := 0; i < m.Chunks; i++ {
		if i >= len(have) || have[i] != 1 {
			return "", badRequest("object %s: missing chunk %d", m.Ref, i)
		}
	}
	defer a.drop(p)
	f, err := os.OpenFile(p, os.O_RDONLY|os.O_CREATE, 0o600)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return "", err
	}
	if n != m.Size || fmt.Sprintf("sha256:%x", h.Sum(nil)) != string(m.Ref) {
		return "", errs.New(errs.E_BAD_SIGNATURE, "bad_hash")
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return "", err
	}
	return a.store.Put(f) // Put rehashes; the bytes are the ones just verified
}
