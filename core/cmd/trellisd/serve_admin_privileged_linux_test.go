//go:build privileged && linux

// Privileged test for the admin endpoint (docs/spec/05-design.md section 2.1 "Admin CLI";
// specs/005 T050): run as root (scripts/priv-linux.sh ./cmd/trellisd), a root peer on the
// admin socket is principal `admin` and reaches approvals.list. Built without runServe so it
// needs no policy directory inside the test container.
package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
)

func TestPrivilegedAdminSocketRootIsAdmin(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("needs root")
	}
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	bs, err := blob.New(filepath.Join(dir, "blobs"))
	if err != nil {
		t.Fatal(err)
	}
	srv := &api.Server{Ledger: w, Blobs: bs, NodeID: "n-test", Principal: servePrincipal(os.Getuid()),
		Logf: t.Logf}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if _, err := serveBroker(ctx, srv, w, brokerSetup{StateDir: filepath.Join(dir, "state"), NodeID: "n-test",
		Policy: fixedDecider{policy.Ask}}); err != nil {
		t.Fatal(err)
	}
	sock := filepath.Join(dir, "admin.sock")
	stop, err := serveAdmin(ctx, srv, sock, true)
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	if fi, err := os.Stat(sock); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("admin socket: %v %v, want mode 0600", fi, err)
	}
	var hello struct {
		Principal string `json:"principal"`
	}
	if err := callCoreRPC(sock, "", "core.hello", map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}}, &hello); err != nil {
		t.Fatalf("core.hello as root: %v", err)
	}
	if hello.Principal != "admin" {
		t.Fatalf("principal = %q, want admin", hello.Principal)
	}
	var list json.RawMessage
	if err := callCoreRPC(sock, "", "approvals.list", map[string]any{}, &list); err != nil {
		t.Fatalf("approvals.list as admin: %v", err)
	}
	t.Logf("approvals.list as admin: %s", list)
}
