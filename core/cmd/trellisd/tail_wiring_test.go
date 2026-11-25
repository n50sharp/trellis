// T189 entry test (spec 013 sprint 14 tail): backup, restore, ctl stage and doctor reached through main.go run() on one
// temp state. None of them answers a stub error; each does its real step.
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

func TestTailCommandsWiredThroughRun(t *testing.T) {
	origAdmin := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = origAdmin })
	root := t.TempDir()
	t.Setenv("TRELLIS_AUX_CONFIG", filepath.Join(root, "noaux"))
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
	backup.Ledger = nil
	sock := filepath.Join(root, "none.sock")
	pipe := `\\.\pipe\none-` + filepath.Base(root)
	key, target := filepath.Join(root, "owner.key"), filepath.Join(root, "tgt")

	noStub := func(what string, code int, out, errOut string, wantOK bool) {
		t.Helper()
		all := strings.ToLower(out + errOut)
		for _, bad := range []string{"stub", "not implemented", "not built", "e_unavailable"} {
			if strings.Contains(all, bad) {
				t.Fatalf("%s answered a stub error: %q %q", what, out, errOut)
			}
		}
		if wantOK && code != 0 {
			t.Fatalf("%s: code %d %q %q", what, code, out, errOut)
		}
	}
	do := func(what string, wantOK bool, args ...string) string {
		t.Helper()
		var o, e bytes.Buffer
		code := run(args, &o, &e)
		noStub(what, code, o.String(), e.String(), wantOK)
		return o.String()
	}
	common := []string{"--state-dir", st, "--socket", sock, "--pipe", pipe}
	do("backup init-key", true, append([]string{"backup", "init-key", "--out", key}, common...)...)
	do("backup run", true, append([]string{"backup", "run", "--target", target}, common...)...)
	ents, _ := os.ReadDir(target)
	if len(ents) != 1 {
		t.Fatalf("target has %d entries", len(ents))
	}
	dir := filepath.Join(target, ents[0].Name())
	do("backup verify", true, "backup", "verify", dir)
	fresh := filepath.Join(root, "fresh")
	if out := do("restore --bump-epoch", true, "restore", dir, "--state-dir", fresh, "--owner-key", key, "--bump-epoch"); !strings.Contains(out, "epoch") {
		t.Fatalf("restore output %q", out)
	}
	if id, err := realm.LoadIdentity(fresh); err != nil || id.Epoch() != 2 {
		t.Fatalf("restored identity %v %v", id, err)
	}
	// ctl stage on a missing bundle fails with a real file error, not a stub.
	var o, e bytes.Buffer
	code := run([]string{"ctl", "stage", filepath.Join(root, "missing.tar"), filepath.Join(root, "missing.sig.json"), "--state-dir", st, "--release-root", filepath.Join(root, "rel")}, &o, &e)
	noStub("ctl stage", code, o.String(), e.String(), false)
	if code == 0 {
		t.Fatalf("ctl stage of a missing bundle succeeded")
	}
	// doctor runs its checks (exit code depends on the host sandbox); it must not answer a stub.
	o.Reset()
	e.Reset()
	code = run([]string{"doctor", "--state-dir", st, "--config", filepath.Join(root, "sandbox.toml"), "--core-config", filepath.Join(root, "core.toml")}, &o, &e)
	noStub("doctor", code, o.String(), e.String(), false)
	if o.Len() == 0 {
		t.Fatalf("doctor printed nothing: %q", e.String())
	}
}
