package main

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/backup"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
)

// Entry test: `trellisd restore` through main.go's dispatch on a backup made by `trellisd backup run`.
func TestRestoreCLI(t *testing.T) {
	root := t.TempDir()
	t.Setenv("TRELLIS_AUX_CONFIG", filepath.Join(root, "noaux"))
	st := filepath.Join(root, "trellis", "state")
	os.MkdirAll(st, 0o755)
	l, _ := ledger.Open(filepath.Join(st, "ledger.db"), "n_test")
	if _, err := realm.CreateOnce(context.Background(), st, "n_test", l); err != nil {
		t.Fatal(err)
	}
	l.Close()
	backup.Ledger = nil // an earlier serve test may leave its closed writer here
	sock := filepath.Join(root, "none.sock")
	pipe := `\\.\pipe\none-` + filepath.Base(root)
	key, target := filepath.Join(root, "owner.key"), filepath.Join(root, "tgt")
	for _, a := range [][]string{{"init-key", "--out", key}, {"run", "--target", target}} {
		var o, e bytes.Buffer
		if a[0] == "run" {
			a = append(a, tempDirFlags(root)...)
		}
		if c := run(append([]string{"backup", a[0], "--state-dir", st, "--socket", sock, "--pipe", pipe}, a[1:]...), &o, &e); c != 0 {
			t.Fatalf("%v: %q", a, e.String())
		}
	}
	ents, _ := os.ReadDir(target)
	dir := filepath.Join(target, ents[0].Name())
	fresh := filepath.Join(root, "fresh")
	var o, e bytes.Buffer
	if c := run(append([]string{"restore", dir, "--state-dir", fresh, "--owner-key", key}, tempDirFlags(root)...), &o, &e); c == 0 || !strings.Contains(e.String(), "--bump-epoch") {
		t.Fatalf("no bump: %d %q", c, e.String())
	}
	o.Reset()
	e.Reset()
	if c := run(append([]string{"restore", dir, "--state-dir", fresh, "--owner-key", key, "--bump-epoch"}, tempDirFlags(root)...), &o, &e); c != 0 || !strings.Contains(o.String(), "announces epoch 2") {
		t.Fatalf("restore: %d %q %q", c, o.String(), e.String())
	}
	if id, err := realm.LoadIdentity(fresh); err != nil || id.Epoch() != 2 {
		t.Fatalf("identity %v %v", id, err)
	}
}
