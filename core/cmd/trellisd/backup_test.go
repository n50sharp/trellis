package main

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
)

// Entry test: `trellisd backup ...` through main.go's dispatch on a temp state dir (no serve running).
func TestBackupCLI(t *testing.T) {
	root := t.TempDir()
	st := filepath.Join(root, "trellis", "state")
	os.MkdirAll(st, 0o755)
	l, err := ledger.Open(filepath.Join(st, "ledger.db"), "n_test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := realm.CreateOnce(context.Background(), st, "n_test", l); err != nil {
		t.Fatal(err)
	}
	l.Close()
	t.Setenv("TRELLIS_AUX_CONFIG", filepath.Join(root, "noaux"))
	sock := filepath.Join(root, "none.sock")
	do := func(args ...string) (int, string, string) {
		var o, e bytes.Buffer
		args = append(args[:2:2], append([]string{"--state-dir", st, "--socket", sock, "--pipe", `\\.\pipe\none-` + filepath.Base(root)}, args[2:]...)...)
		return run(args, &o, &e), o.String(), e.String()
	}
	if code, _, e := do("backup", "run"); code == 0 || !strings.Contains(e, "no owner backup key") {
		t.Fatalf("no key: %d %q", code, e)
	}
	key := filepath.Join(root, "owner.key")
	if code, o, e := do("backup", "init-key", "--out", key); code != 0 || !strings.Contains(o, "fingerprint") {
		t.Fatalf("init-key: %d %q %q", code, o, e)
	}
	if fi, _ := os.Stat(key); fi == nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("key mode: %v", fi)
	}
	if code, _, _ := do("backup", "init-key", "--out", key); code == 0 {
		t.Fatal("init-key replaced without --force")
	}
	target := filepath.Join(root, "tgt")
	code, o, e := do("backup", "run", "--target", target)
	if code != 0 || !strings.Contains(o, `"integrity":"ok"`) {
		t.Fatalf("run: %d %q %q", code, o, e)
	}
	ents, _ := os.ReadDir(target)
	if len(ents) != 1 {
		t.Fatalf("target has %d entries", len(ents))
	}
	dir := filepath.Join(target, ents[0].Name())
	if code, _, e := do("backup", "verify", dir); code != 0 {
		t.Fatalf("verify: %d %q", code, e)
	}
	os.WriteFile(filepath.Join(dir, "core", "realm", "epoch"), []byte("9\n"), 0o644)
	if code, _, _ := do("backup", "verify", dir); code == 0 {
		t.Fatal("tampered backup verified")
	}
}
