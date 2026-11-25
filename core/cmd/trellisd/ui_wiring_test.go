// T215 entry test (spec 015 sprint 15): `trellisd serve` as an overlord on a temp state with a fake tailnet.
// POST /ops/setup/provider through the front door stores the key in the vault; fleet.invites and term.run answer
// through the real api server. term.run is proven routed to the term package (agent lookup answers, not a stub or
// unknown method); the forbid decision needs an OS agent account (/etc/passwd trellis-a-*), which main.go gives no seam
// for, so it stays in internal/term TestForbidRunsNothing and the privileged suite.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/tailnet"
	"trellis.dev/core/internal/vault"
)

type uiLoginNode struct {
	tailnet.Node
	logins map[string]string
}

func (n uiLoginNode) WhoIsLogin(ctx context.Context, addr string) (tailnet.Peer, string, error) {
	p, err := n.WhoIs(ctx, addr)
	return p, n.logins[p.Host], err
}

func TestUIFlowWiredThroughServe(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("unix socket test runs on linux")
	}
	origAdmin := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = origAdmin })
	origAdminFn := adminPrincipalFn
	adminPrincipalFn = func(api.Peer) (string, error) { return "admin", nil }
	t.Cleanup(func() { adminPrincipalFn = origAdminFn })
	origPrincipalFn := servePrincipalFn
	servePrincipalFn = func(int) func(api.Peer) (string, error) {
		return func(api.Peer) (string, error) { return "aux", nil }
	}
	t.Cleanup(func() { servePrincipalFn = origPrincipalFn })

	fn := tailnet.NewFakeNet()
	ovDir := filepath.Join(t.TempDir(), "ov")
	ovNode := fn.AddNode(tailnet.Peer{Host: "trellis-overlord-o", Tags: []string{tailnet.TagOverlord}, Online: true})
	owner := fn.AddNode(tailnet.Peer{Host: "laptop", Online: true})
	logins := map[string]string{"laptop": "owner@example.test"}
	newFleetNode = func(c tailnet.Config) (tailnet.Node, error) { return uiLoginNode{Node: ovNode, logins: logins}, nil }
	t.Cleanup(func() { newFleetNode = nil })

	if err := os.MkdirAll(ovDir, 0o700); err != nil {
		t.Fatal(err)
	}
	cfg := filepath.Join(ovDir, "core.toml")
	if err := os.WriteFile(cfg, []byte("[fleet]\nenabled = true\nhostname = \"o\"\nowner_login = \"owner@example.test\"\nheartbeat_s = 1\nlease_s = 1\ncred_ttl_s = 60\nrequire_cred = true\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, sock := testCtlEndpoint(t)
	_, admin := testCtlEndpoint(t)
	args := append([]string{"serve", "--state-dir", ovDir, "--ledger", filepath.Join(ovDir, "ledger.db"),
		"--policy", filepath.Join("..", "..", "..", "policy"), "--core-config", cfg, "--role", "overlord", "--socket", sock, "--egress", filepath.Join(ovDir, "egress.toml")},
		testAdminArgs(admin)...)
	cancel, done, _, errBuf := startTestServeNode(t, args)
	t.Cleanup(func() { cancel(); <-done })

	var rst fleetd.RealmStatus
	deadline := time.Now().Add(5 * time.Second)
	for {
		if callCoreRPC(admin, "", "realm.status", nil, &rst) == nil && rst.State == string(realm.StateActive) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("overlord realm not active: %+v %s", rst, errBuf.String())
		}
		time.Sleep(20 * time.Millisecond)
	}

	// 1. The front door stores the AI key in the vault and never echoes it.
	addr, _ := ovNode.Self().Addr()
	hp := net.JoinHostPort(addr.String(), fleetd.PortFrontDoor)
	hc := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{DisableKeepAlives: true,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return owner.Dial(ctx, "tcp", hp) }}}
	const key = "sk-ui-wiring-test-key"
	body, _ := json.Marshal(map[string]string{"provider": "example", "base_url": "https://llm.example.test/v1", "api": "chat", "model": "m1", "key": key})
	req, _ := http.NewRequest("POST", "http://"+hp+"/ops/setup/provider", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	resp, err := hc.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	out, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(string(out), `"key_set":true`) || strings.Contains(string(out), key) {
		t.Fatalf("POST /ops/setup/provider = %d %s (serve: %s)", resp.StatusCode, out, errBuf.String())
	}
	v, err := vault.Open(ovDir)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := v.Use(vault.ScopeNode, "provider.example", "core", "test", ""); err != nil || string(got) != key {
		t.Fatalf("vault key = %q, %v", got, err)
	}

	// 2. fleet.invites and term.run answer through the real api server.
	var inv struct {
		Invites []any `json:"invites"`
	}
	if err := callCoreRPC(sock, "", "fleet.invites", map[string]any{}, &inv); err != nil {
		t.Fatalf("fleet.invites: %v", err)
	}
	// term.run reaches the term package: an unprivileged test box has no agent OS account, so the call is answered by the
	// agent lookup (E_BAD_REQUEST), proving the route is not a stub, not unknown, and not permission-refused. The forbid
	// decision itself (policy refuses, nothing runs) is covered in internal/term; the privileged suite runs it with an agent.
	params := map[string]any{"request_id": "r-forbid", "command": "mkfs.ext4 /dev/sdb1", "approved_by": "human:owner@example.test", "agent": "overlord"}
	err = callCoreRPC(sock, "", "term.run", params, &struct{}{})
	if err == nil || !strings.Contains(err.Error(), "unknown agent for term.run") {
		t.Fatalf("term.run = %v, want the term package's unknown-agent answer", err)
	}
}
