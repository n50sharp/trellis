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
		if args[1] == "run" {
			args = append(args, tempDirFlags(root)...)
		}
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

// tempDirFlags points every dir outside the state dir at root, so a CLI test never reads or writes this machine's
// install (bk0 Evidence 11).
func tempDirFlags(root string) []string {
	return []string{"--aux-config", filepath.Join(root, "auxconf"), "--aux-state", filepath.Join(root, "auxstate"),
		"--core-config", filepath.Join(root, "config", "core.toml"), "--homes-dir", filepath.Join(root, "agents")}
}

// bk1a: a minion takes the fleet owner key with `backup set-key`, backs itself up, and `trellisd restore` brings it
// back as a minion without --bump-epoch.
func TestBackupMinionCLI(t *testing.T) {
	root := t.TempDir()
	ctx := context.Background()
	ost, st := filepath.Join(root, "overlord"), filepath.Join(root, "minion")
	os.MkdirAll(ost, 0o755)
	ol, err := ledger.Open(filepath.Join(ost, "ledger.db"), "n_over")
	if err != nil {
		t.Fatal(err)
	}
	id, err := realm.CreateOnce(ctx, ost, "n_over", ol)
	ol.Close()
	if err != nil {
		t.Fatal(err)
	}
	pin := filepath.Join(root, "pin.json")
	if err := realm.Export(pin, id, "nodekey:o", "100.64.0.1:4222", "over"); err != nil {
		t.Fatal(err)
	}
	os.MkdirAll(st, 0o755)
	ml, err := ledger.Open(filepath.Join(st, "ledger.db"), "n_min")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := realm.Install(st, pin, false); err != nil {
		t.Fatal(err)
	}
	if err := realm.SetRole(ctx, st, realm.RoleMinion, "admin", "test", false, ml); err != nil {
		t.Fatal(err)
	}
	ml.Close()
	sock, pipe := filepath.Join(root, "none.sock"), `\\.\pipe\none-`+filepath.Base(root)
	do := func(args ...string) (int, string, string) {
		var o, e bytes.Buffer
		return run(args, &o, &e), o.String(), e.String()
	}
	key := filepath.Join(root, "owner.key")
	if c, _, e := do("backup", "init-key", "--state-dir", ost, "--out", key); c != 0 {
		t.Fatalf("init-key: %q", e)
	}
	if c, o, e := do("backup", "set-key", filepath.Join(ost, "backup", "owner.pub"), "--state-dir", st); c != 0 || !strings.Contains(o, "sealed to owner key") {
		t.Fatalf("set-key: %d %q %q", c, o, e)
	}
	if c, _, e := do("backup", "set-key", "--state-dir", st); c != 2 {
		t.Fatalf("set-key without a file: %d %q", c, e)
	}
	target := filepath.Join(root, "tgt")
	args := append([]string{"backup", "run", "--state-dir", st, "--socket", sock, "--pipe", pipe, "--target", target}, tempDirFlags(root)...)
	if c, o, e := do(args...); c != 0 || !strings.Contains(o, `"integrity":"ok"`) {
		t.Fatalf("minion run: %d %q %q", c, o, e)
	}
	ents, _ := os.ReadDir(target)
	if len(ents) != 1 {
		t.Fatalf("target has %d entries", len(ents))
	}
	fresh := filepath.Join(root, "fresh")
	args = append([]string{"restore", filepath.Join(target, ents[0].Name()), "--state-dir", fresh, "--owner-key", key}, tempDirFlags(root)...)
	if c, o, e := do(args...); c != 0 || !strings.Contains(o, "minion") {
		t.Fatalf("minion restore: %d %q %q", c, o, e)
	}
	if role, err := realm.LoadRole(fresh); err != nil || role != realm.RoleMinion {
		t.Fatalf("restored role %q %v", role, err)
	}
}
