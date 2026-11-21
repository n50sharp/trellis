// Tests for the admin endpoint of `trellisd serve` (docs/spec/05-design.md section 2.1 "Admin CLI";
// specs/005-m1-agent-works-unattended T050).
package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
)

// startServeWithAdmin runs `trellisd serve` with an aux socket and an admin socket in a temp
// dir and returns both paths once the admin socket exists.
func startServeWithAdmin(t *testing.T) (auxSock, adminSock string) {
	t.Helper()
	if runtime.GOOS != "linux" {
		t.Skip("unix socket test runs on linux")
	}
	dir, err := os.MkdirTemp("/tmp", "tr-admin-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	auxSock, adminSock = filepath.Join(dir, "aux.sock"), filepath.Join(dir, "admin.sock")
	ctx, cancel := context.WithCancel(context.Background())
	var stdout, stderr bytes.Buffer
	codeCh := make(chan int, 1)
	go func() {
		codeCh <- runContext(ctx, []string{"serve", "--ledger", filepath.Join(dir, "ledger.db"),
			"--socket", auxSock, "--admin-socket", adminSock, "--policy", filepath.Join("..", "..", "..", "policy"),
			"--core-config", filepath.Join(dir, "core.toml")}, &stdout, &stderr)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-codeCh:
		case <-time.After(2 * time.Second):
			t.Error("serve did not exit within 2s")
		}
	})
	deadline := time.Now().Add(1500 * time.Millisecond)
	for {
		if _, err := os.Stat(adminSock); err == nil {
			break
		}
		select {
		case code := <-codeCh:
			t.Fatalf("serve exited %d before the admin socket appeared: %s", code, stderr.String())
		default:
		}
		if time.Now().After(deadline) {
			t.Fatalf("admin socket %s did not appear", adminSock)
		}
		time.Sleep(10 * time.Millisecond)
	}
	return auxSock, adminSock
}

func errCode(err error) string {
	var e *errs.Error
	if errors.As(err, &e) {
		return string(e.Code)
	}
	return ""
}

func TestServeAdminSocketRefusesNonRoot(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("needs a non-root peer")
	}
	_, adminSock := startServeWithAdmin(t)
	fi, err := os.Stat(adminSock)
	if err != nil {
		t.Fatal(err)
	}
	if fi.Mode().Perm() != 0o600 {
		t.Fatalf("admin socket mode = %v, want 0600", fi.Mode().Perm())
	}
	// Refused before any method runs: a known admin method, a harmless one and an unknown one
	// all get E_FORBIDDEN.
	for _, m := range []string{"approvals.list", "core.hello", "no.such.method"} {
		err := callCoreRPC(adminSock, "", m, map[string]any{}, nil)
		if got := errCode(err); got != "E_FORBIDDEN" {
			t.Fatalf("%s as uid %d on the admin socket: err=%v code=%q, want E_FORBIDDEN", m, os.Geteuid(), err, got)
		}
	}
}

func TestAdminPrincipal(t *testing.T) {
	if p, err := adminPrincipal(api.Peer{UID: 0, PID: 1}); err != nil || p != "admin" {
		t.Fatalf("root: %q %v, want admin", p, err)
	}
	for _, uid := range []int{1, 1000, 65534} {
		p, err := adminPrincipal(api.Peer{UID: uid, PID: 7})
		if err == nil || !errors.Is(err, api.ErrPeerForbidden) {
			t.Fatalf("uid %d: %q %v, want ErrPeerForbidden", uid, p, err)
		}
	}
	p, err := adminPrincipal(api.Peer{UID: -1, PID: 7})
	if runtime.GOOS == "windows" {
		if err != nil || p != "admin" {
			t.Fatalf("windows peer (pipe DACL already checked): %q %v", p, err)
		}
	} else if err == nil {
		t.Fatalf("uid -1 on unix: got %q, want refused", p)
	}
}

func TestAuxPrincipalStillForbiddenForAdminMethods(t *testing.T) {
	for _, m := range []string{"approvals.list", "approvals.show", "approvals.decide", "audit.export", "budget.set"} {
		if api.IsMethodAllowed(m, "aux") {
			t.Errorf("aux may call %s; it must stay admin-only", m)
		}
		if !api.IsMethodAllowed(m, "admin") {
			t.Errorf("admin may not call %s", m)
		}
	}
	for _, m := range []string{"blob.get", "budget.status"} {
		if !api.IsMethodAllowed(m, "admin") {
			t.Errorf("admin needs %s", m)
		}
	}
	// End to end on the aux socket: the server answers E_FORBIDDEN, not the method.
	auxSock, _ := startServeWithAdmin(t)
	for _, c := range []struct {
		method string
		params any
	}{
		{"approvals.decide", api.ApprovalsDecideParams{ID: "x", Decision: "approve"}},
		{"audit.export", map[string]any{}},
		{"budget.set", map[string]any{"scope": "fleet", "limit_usd": 1}},
	} {
		err := callCoreRPC(auxSock, "", c.method, c.params, nil)
		if got := errCode(err); got != "E_FORBIDDEN" {
			t.Fatalf("%s as aux: err=%v code=%q, want E_FORBIDDEN", c.method, err, got)
		}
	}
}

func TestAdminEndpointSelection(t *testing.T) {
	orig := currentIsAdmin
	t.Cleanup(func() { currentIsAdmin = orig })
	def := defaultAdminSocket
	if runtime.GOOS == "windows" {
		def = defaultAdminPipe
	}
	for _, c := range []struct {
		name         string
		admin        bool
		socket, pipe string
		want         string
		wantExplicit bool
		wantErr      bool
	}{
		{name: "non-admin, no flag: no admin endpoint", want: ""},
		{name: "admin, no flag: OS default", admin: true, want: def},
		{name: "explicit socket", socket: "/tmp/x/admin.sock", want: "/tmp/x/admin.sock", wantExplicit: true},
		{name: "explicit pipe", pipe: `\\.\pipe\trellis-core-admin-t`, want: `\\.\pipe\trellis-core-admin-t`, wantExplicit: true},
		{name: "both", socket: "/a", pipe: "b", wantErr: true},
	} {
		t.Run(c.name, func(t *testing.T) {
			currentIsAdmin = func() bool { return c.admin }
			got, explicit, err := adminEndpoint(c.socket, c.pipe)
			if c.wantErr {
				if err == nil {
					t.Fatalf("got %q, want error", got)
				}
				return
			}
			if err != nil || got != c.want || explicit != c.wantExplicit {
				t.Fatalf("got %q explicit=%v err=%v, want %q explicit=%v", got, explicit, err, c.want, c.wantExplicit)
			}
		})
	}
}

func TestAdminPipeSDDL(t *testing.T) {
	// Administrators (BA) and SYSTEM (SY) only, protected DACL (no inherited entries).
	if got, want := api.PipeSDDL(adminPipeSID), "D:P(A;;GA;;;SY)(A;;GA;;;BA)"; got != want {
		t.Fatalf("admin pipe SDDL = %q, want %q", got, want)
	}
}

// The admin socket's directory is shared with the agent sockets, so it must stay traversable.
func TestEnsureAdminDirIs0755(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix directory mode")
	}
	ep := filepath.Join(t.TempDir(), "core", "admin.sock")
	ensureAdminDir(ep)
	fi, err := os.Stat(filepath.Dir(ep))
	if err != nil {
		t.Fatal(err)
	}
	if got := fi.Mode().Perm(); got != 0o755 {
		t.Fatalf("admin socket dir mode = %o, want 755", got)
	}
}
