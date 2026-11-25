package backup

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
)

// NewTestState builds <tmp>/trellis/state with a ledger, registry, realm, a blob and a policy version.
func newState(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	st := filepath.Join(root, "trellis", "state")
	if err := os.MkdirAll(st, 0o755); err != nil {
		t.Fatal(err)
	}
	l, err := ledger.Open(filepath.Join(st, "ledger.db"), "n_test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := realm.CreateOnce(context.Background(), st, "n_test", l); err != nil {
		t.Fatal(err)
	}
	l.Close()
	r, err := registry.Open(st)
	if err != nil {
		t.Fatal(err)
	}
	r.Close()
	os.MkdirAll(filepath.Join(st, "blobs", "ab"), 0o755)
	os.WriteFile(filepath.Join(st, "blobs", "ab", "cd"), []byte("blob"), 0o644)
	os.MkdirAll(filepath.Join(st, "policy", "versions", "1"), 0o755)
	os.WriteFile(filepath.Join(st, "policy", "versions", "1", "meta.json"), []byte("{}"), 0o644)
	aux := filepath.Join(root, "aux")
	os.MkdirAll(aux, 0o755)
	os.WriteFile(filepath.Join(aux, "aux.toml"), []byte("x=1\n"), 0o644)
	t.Setenv("TRELLIS_AUX_CONFIG", aux)
	return st
}

func TestRunVerifyKeepAndKey(t *testing.T) {
	OpenOwnLedger = true
	t.Cleanup(func() { OpenOwnLedger = false })
	st := newState(t)
	if _, err := Run(st, RunParams{}); err == nil || !strings.Contains(err.Error(), "no owner backup key: run trellisd backup init-key --out <file>") {
		t.Fatalf("want no-key error, got %v", err)
	}
	keyFile := filepath.Join(t.TempDir(), "owner.key")
	fp, err := InitKey(st, keyFile, false)
	if err != nil || fp == "" {
		t.Fatal(fp, err)
	}
	if _, err := InitKey(st, keyFile, false); err == nil {
		t.Fatal("init-key replaced an existing key without --force")
	}
	target := t.TempDir()
	tick := time.Date(2026, 11, 25, 10, 0, 0, 0, time.UTC)
	now = func() time.Time { tick = tick.Add(time.Second); return tick }
	t.Cleanup(func() { now = time.Now })
	var res RunResult
	for i := 0; i < 4; i++ {
		if res, err = Run(st, RunParams{Target: target, Keep: 2}); err != nil || !res.OK || res.Integrity != "ok" {
			t.Fatalf("run %d: %+v %v", i, res, err)
		}
	}
	ents, _ := os.ReadDir(target)
	if len(ents) != 2 {
		t.Fatalf("keep=2 left %d backups", len(ents))
	}
	for _, f := range []string{"core/ledger.db", "core/registry.db", "core/realm/realm_id", "core/realm/epoch", "core/blobs/ab/cd", "policy/versions/1/meta.json", "aux/config/aux.toml", "core/realm.key.enc"} {
		if _, err := os.Stat(filepath.Join(res.Dir, filepath.FromSlash(f))); err != nil {
			t.Fatalf("missing %s: %v", f, err)
		}
	}
	priv, _ := os.ReadFile(keyFile)
	pk, _ := ParsePrivate(priv)
	enc, _ := os.ReadFile(filepath.Join(res.Dir, "core", "realm.key.enc"))
	plain, err := Open(pk, enc)
	orig, _ := os.ReadFile(filepath.Join(st, "realm", "realm.key"))
	if err != nil || string(plain) != string(orig) {
		t.Fatalf("realm key does not round-trip: %v", err)
	}
	if _, err := os.Stat(filepath.Join(res.Dir, "core", "realm", "realm.key")); err == nil {
		t.Fatal("plain realm key was backed up")
	}
	s, _ := Status(st)
	if s.Last["backup_id"] != res.BackupID || s.KeyFP == nil || *s.KeyFP != fp {
		t.Fatalf("status %+v", s)
	}
	w, _ := ledger.Open(filepath.Join(st, "ledger.db"), "n_test")
	evs, _ := w.Read(1, 100)
	w.Close()
	n := 0
	for _, e := range evs {
		if e.Kind == "backup_run" {
			n++
		}
	}
	if n != 4 {
		t.Fatalf("backup_run events = %d, want 4", n)
	}
	if err := Verify(res.Dir); err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(res.Dir, "core", "blobs", "ab", "cd")
	os.WriteFile(p, []byte("bloc"), 0o644)
	if err := Verify(res.Dir); err == nil {
		t.Fatal("flipped byte verified")
	}
}
