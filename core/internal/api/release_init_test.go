package api

import (
	"crypto/ed25519"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/release"
)

// A node with no aux release manager answers release.apply with E_UNAVAILABLE; it used to panic on a nil manager
// (found by e2e009 F5: serve never built Tail.Release). ReleaseInit builds it once, on the first call.
func TestReleaseApplyWithoutManagerAndLazyInit(t *testing.T) {
	s := &Server{}
	if m, _, err := s.releaseDeps(); err != nil || m != nil {
		t.Fatalf("no manager configured: %v %v", m, err)
	}
	bs, err := blob.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h, _ := bs.Put(strings.NewReader("x"))
	if _, err := release.Apply(nil, bs, nil, []release.ApplyTarget{{Name: "aux", Kind: "aux", Ref: h.String(), SigRef: h.String()}}); err == nil || err.(*errs.Error).Code != errs.E_UNAVAILABLE {
		t.Fatalf("aux apply without a manager: %v", err)
	}
	calls := 0
	s = &Server{Tail: TailConfig{ReleaseInit: func() (*release.Manager, []ed25519.PublicKey, error) {
		calls++
		m, err := release.NewManager(release.Config{Root: t.TempDir()})
		return m, []ed25519.PublicKey{make(ed25519.PublicKey, ed25519.PublicKeySize)}, err
	}}}
	for i := 0; i < 2; i++ {
		m, keys, err := s.releaseDeps()
		if err != nil || m == nil || len(keys) != 1 {
			t.Fatalf("init: %v %v %v", m, keys, err)
		}
	}
	if calls != 1 {
		t.Fatalf("ReleaseInit ran %d times, want 1", calls)
	}
}

func TestHelloReportsActiveAuxVersion(t *testing.T) {
	root := t.TempDir()
	state := filepath.Join(root, "core")
	s := &Server{Tail: TailConfig{StateDir: state}}
	if v := s.activeAuxVersion(); v != "" {
		t.Fatalf("no aux staged: %q", v)
	}
	if err := os.MkdirAll(filepath.Join(root, "aux"), 0o755); err != nil {
		t.Fatal(err)
	}
	st := `{"current":"b","lkg":"a","slots":{"a":{"version":"1.0.0","status":"idle"},"b":{"version":"9.1.0","status":"active"}}}`
	if err := os.WriteFile(filepath.Join(root, "aux", "state.json"), []byte(st), 0o600); err != nil {
		t.Fatal(err)
	}
	if v := s.activeAuxVersion(); v != "9.1.0" {
		t.Fatalf("active aux version = %q, want 9.1.0", v)
	}
}
