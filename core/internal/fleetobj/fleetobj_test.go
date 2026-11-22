package fleetobj

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/errs"
)

func newStore(t *testing.T) *blob.Store {
	t.Helper()
	s, err := blob.New(filepath.Join(t.TempDir(), "blobs"))
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func putRandom(t *testing.T, s *blob.Store, n int) (blob.Hash, []byte) {
	t.Helper()
	data := make([]byte, n)
	if _, err := rand.Read(data); err != nil {
		t.Fatal(err)
	}
	h, err := s.Put(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	return h, data
}

func split(t *testing.T, s *blob.Store, ref blob.Hash) ([]Chunk, Manifest) {
	t.Helper()
	var chunks []Chunk
	m, err := Split(s, ref, ChunkSize, DefaultMax, func(c Chunk) error { chunks = append(chunks, c); return nil })
	if err != nil {
		t.Fatal(err)
	}
	return chunks, m
}

func openAsm(t *testing.T) (*Assembler, *blob.Store, string) {
	t.Helper()
	dst := newStore(t)
	state := t.TempDir()
	a, err := Open(state, dst)
	if err != nil {
		t.Fatal(err)
	}
	return a, dst, state
}

func code(err error) string {
	var e *errs.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}

func readBlob(t *testing.T, s *blob.Store, h blob.Hash) []byte {
	t.Helper()
	r, err := s.Get(h)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	b, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestSplitManifestAndJSON(t *testing.T) {
	src := newStore(t)
	ref, data := putRandom(t, src, 2*ChunkSize+5)
	chunks, m := split(t, src, ref)
	if m.Ref != ref || m.Size != int64(len(data)) || m.Chunks != 3 || m.ChunkSize != ChunkSize || len(chunks) != 3 {
		t.Fatalf("manifest %+v, %d chunks", m, len(chunks))
	}
	if len(chunks[2].Data) != 5 || chunks[1].Index != 1 {
		t.Fatalf("bad chunk layout")
	}
	b, _ := json.Marshal(chunks[2])
	var raw map[string]any
	_ = json.Unmarshal(b, &raw)
	if len(raw) != 3 || raw["data"] == nil || raw["ref"] != string(ref) {
		t.Fatalf("chunk json %s", b)
	}
	b, _ = json.Marshal(m)
	if !strings.Contains(string(b), `"chunk_size":131072`) {
		t.Fatalf("manifest json %s", b)
	}
}

func TestSplitOversizeRefused(t *testing.T) {
	src := newStore(t)
	ref, _ := putRandom(t, src, 1000)
	_, err := Split(src, ref, 100, 999, func(Chunk) error { return nil })
	if code(err) != errs.E_BAD_REQUEST {
		t.Fatalf("want E_BAD_REQUEST, got %v", err)
	}
}

func TestRoundTrip64MiB(t *testing.T) {
	src := newStore(t)
	ref, _ := putRandom(t, src, DefaultMax)
	a, dst, state := openAsm(t)
	n := 0
	m, err := Split(src, ref, ChunkSize, DefaultMax, func(c Chunk) error { n++; return a.Add(c) })
	if err != nil {
		t.Fatal(err)
	}
	if n != 512 {
		t.Fatalf("chunks %d", n)
	}
	got, err := a.Done(m)
	if err != nil || got != ref || !dst.Has(ref) {
		t.Fatalf("done %v %v", got, err)
	}
	if left, _ := os.ReadDir(filepath.Join(state, "objects")); len(left) != 0 {
		t.Fatalf("part left behind: %v", left)
	}
}

func TestRedeliveredAndOutOfOrder(t *testing.T) {
	src := newStore(t)
	ref, data := putRandom(t, src, 5*ChunkSize+77)
	chunks, m := split(t, src, ref)
	a, dst, _ := openAsm(t)
	for _, i := range []int{5, 3, 0, 3, 4, 1, 5, 2, 0} {
		if err := a.Add(chunks[i]); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := a.Done(m); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(readBlob(t, dst, ref), data) {
		t.Fatal("content differs")
	}
	if err := a.Add(chunks[1]); err != nil { // late redelivery after commit
		t.Fatal(err)
	}
	if got, err := a.Done(m); err != nil || got != ref { // redelivered obj.done
		t.Fatalf("second done %v %v", got, err)
	}
}

func TestMissingChunk(t *testing.T) {
	src := newStore(t)
	ref, _ := putRandom(t, src, 3*ChunkSize)
	chunks, m := split(t, src, ref)
	a, dst, _ := openAsm(t)
	_ = a.Add(chunks[0])
	_ = a.Add(chunks[2])
	if _, err := a.Done(m); code(err) != errs.E_BAD_REQUEST || !strings.Contains(err.Error(), "missing chunk 1") {
		t.Fatalf("want missing chunk, got %v", err)
	}
	if dst.Has(ref) {
		t.Fatal("stored with a missing chunk")
	}
	_ = a.Add(chunks[1]) // late delivery still completes
	if _, err := a.Done(m); err != nil {
		t.Fatal(err)
	}
}

func TestFlippedByteRejected(t *testing.T) {
	src := newStore(t)
	ref, _ := putRandom(t, src, 2*ChunkSize)
	chunks, m := split(t, src, ref)
	a, dst, state := openAsm(t)
	chunks[1].Data[100] ^= 1
	for _, c := range chunks {
		_ = a.Add(c)
	}
	_, err := a.Done(m)
	if code(err) != errs.E_BAD_SIGNATURE || !strings.Contains(err.Error(), "bad_hash") {
		t.Fatalf("want bad_hash, got %v", err)
	}
	if dst.Has(ref) {
		t.Fatal("bad object stored")
	}
	if left, _ := os.ReadDir(filepath.Join(state, "objects")); len(left) != 0 {
		t.Fatalf("part not deleted: %v", left)
	}
}

func TestAddRefusals(t *testing.T) {
	a, _, _ := openAsm(t)
	ref := blob.Sum256([]byte("x"))
	for name, c := range map[string]Chunk{
		"index":    {Ref: ref, Index: DefaultMax / ChunkSize, Data: []byte("a")},
		"negative": {Ref: ref, Index: -1, Data: []byte("a")},
		"long":     {Ref: ref, Index: 0, Data: make([]byte, ChunkSize+1)},
		"ref":      {Ref: "sha256:nope", Index: 0, Data: []byte("a")},
	} {
		if err := a.Add(c); code(err) != errs.E_BAD_REQUEST {
			t.Errorf("%s: want E_BAD_REQUEST, got %v", name, err)
		}
	}
	if _, err := a.Done(Manifest{Ref: ref, Size: DefaultMax + 1, Chunks: 513, ChunkSize: ChunkSize}); code(err) != errs.E_BAD_REQUEST {
		t.Errorf("oversize manifest: %v", err)
	}
}

func TestPruneOldParts(t *testing.T) {
	state := t.TempDir()
	dir := filepath.Join(state, "objects")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	old, fresh := filepath.Join(dir, "aa.part"), filepath.Join(dir, "bb.part")
	for _, p := range []string{old, old + ".have", fresh} {
		if err := os.WriteFile(p, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	past := time.Now().Add(-25 * time.Hour)
	_ = os.Chtimes(old, past, past)
	_ = os.Chtimes(old+".have", past, past)
	if _, err := Open(state, newStore(t)); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{old, old + ".have"} {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Errorf("%s not pruned", p)
		}
	}
	if _, err := os.Stat(fresh); err != nil {
		t.Errorf("fresh part pruned: %v", err)
	}
}
