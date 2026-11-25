package fleetd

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

	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/join"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/tailnet"
)

type loginTailnetNode struct {
	tailnet.Node
	logins map[string]string
}

func (n loginTailnetNode) WhoIsLogin(ctx context.Context, addr string) (tailnet.Peer, string, error) {
	p, err := n.WhoIs(ctx, addr)
	return p, n.logins[p.Host], err
}

func setupDo(t *testing.T, ov *side, from *tailnet.FakeNode, method, path string, body any) (*http.Response, string) {
	t.Helper()
	addr, _ := ov.node.Self().Addr()
	hp := net.JoinHostPort(addr.String(), PortFrontDoor)
	cl := &http.Client{
		Timeout:       5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{
			DisableKeepAlives: true,
			DialContext:       func(ctx context.Context, _, _ string) (net.Conn, error) { return from.Dial(ctx, "tcp", hp) },
		},
	}
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, "http://"+hp+path, rd)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := cl.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp, string(b)
}

func TestFrontDoorSetupClaimAndOpsFlow(t *testing.T) {
	getDir, shSHA, psSHA, _ := writeFakeGetDir(t)
	fn := tailnet.NewFakeNet()
	logins := map[string]string{
		"laptop":     "cheng@example.com",
		"trellis-mi": "cheng@example.com",
		"guest":      "guest@example.com",
	}
	ov := s7Overlord(t, fn, func(c *Config) {
		c.GetDir = getDir
		prev := c.NewNode
		c.NewNode = func(tc tailnet.Config) (tailnet.Node, error) {
			n, err := prev(tc)
			if err != nil {
				return nil, err
			}
			return loginTailnetNode{Node: n, logins: logins}, nil
		}
	})

	cfgPath := filepath.Join(t.TempDir(), "core.toml")
	if err := os.WriteFile(cfgPath, []byte("[budget]\nagent_daily_usd = 5.0\n\n[fleet]\nenabled = true\nhostname = \"ov\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	ov.rt.SetCanvas(Canvas{ConfigPath: cfgPath, GetDir: getDir})
	t.Cleanup(func() { canvases.Delete(ov.rt) })

	owner := fn.AddNode(tailnet.Peer{Host: "laptop", Online: true})
	tagged := fn.AddNode(tailnet.Peer{Host: "trellis-mi", Tags: []string{tailnet.TagMinion}, Online: true})
	other := fn.AddNode(tailnet.Peer{Host: "guest", Online: true})

	// Before claim, /ops/setup is refused (no owner yet).
	if resp, _ := setupDo(t, ov, owner, "GET", "/ops/setup", nil); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("GET /ops/setup before claim = %d, want 403", resp.StatusCode)
	}

	// Expired claim token is refused (403).
	expiredRaw, _ := json.Marshal(setupClaimRecord{
		TokenHash: tokenHashHex("expired-tok"),
		ExpiresAt: time.Now().UTC().Add(-time.Minute).Format(time.RFC3339Nano),
	})
	if err := os.WriteFile(filepath.Join(ov.rt.cfg.StateDir, setupClaimFile), expiredRaw, 0o600); err != nil {
		t.Fatal(err)
	}
	if resp, _ := setupDo(t, ov, owner, "GET", "/setup/claim?t=expired-tok", nil); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expired token = %d, want 403", resp.StatusCode)
	}

	tok, _, err := MintSetupClaim(ov.rt.cfg.StateDir, 15*time.Minute)
	if err != nil {
		t.Fatal(err)
	}

	// Wrong token and tagged device are refused (403).
	if resp, _ := setupDo(t, ov, owner, "GET", "/setup/claim?t=wrong-token", nil); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("wrong token = %d, want 403", resp.StatusCode)
	}
	if resp, _ := setupDo(t, ov, tagged, "GET", "/setup/claim?t="+tok, nil); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("tagged claim = %d, want 403", resp.StatusCode)
	}

	// Untagged device claims once -> writes owner_login, sets live owner, consumes token, 302.
	resp, _ := setupDo(t, ov, owner, "GET", "/setup/claim?t="+tok, nil)
	if resp.StatusCode != http.StatusFound || resp.Header.Get("Location") != "/mission/static/welcome.html" {
		t.Fatalf("claim = %d Location=%q, want 302 /mission/static/welcome.html", resp.StatusCode, resp.Header.Get("Location"))
	}
	// Second claim with the same token is refused.
	if resp, _ := setupDo(t, ov, owner, "GET", "/setup/claim?t="+tok, nil); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("second claim = %d, want 403", resp.StatusCode)
	}

	fc, err := budget.LoadFleetConfig(cfgPath)
	if err != nil || fc.OwnerLogin != "cheng@example.com" || !fc.Enabled || fc.Hostname != "ov" {
		t.Fatalf("fleet config after claim = %+v, err=%v", fc, err)
	}
	bc, err := budget.LoadConfig(cfgPath)
	if err != nil || bc.AgentDailyUSD != 5.0 {
		t.Fatalf("budget config lost after claim = %+v, err=%v", bc, err)
	}

	// Non-owner cannot call /ops/setup.
	if resp, _ := setupDo(t, ov, other, "GET", "/ops/setup", nil); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("other GET /ops/setup = %d, want 403", resp.StatusCode)
	}

	// Owner GET /ops/setup before authkey.
	resp, body := setupDo(t, ov, owner, "GET", "/ops/setup", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /ops/setup = %d %s", resp.StatusCode, body)
	}
	var st SetupStatus
	if err := json.Unmarshal([]byte(body), &st); err != nil {
		t.Fatal(err)
	}
	if st.OwnerLogin != "cheng@example.com" || st.AuthKeyPresent || !st.GetDirOK || st.OverlordHost == "" {
		t.Fatalf("unexpected setup status = %+v", st)
	}

	// Empty authkey -> 400.
	if resp, _ := setupDo(t, ov, owner, "POST", "/ops/setup/authkey", map[string]string{"authkey": "   "}); resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("empty authkey = %d, want 400", resp.StatusCode)
	}

	// POST /ops/setup/authkey writes pending.authkey 0600, 409 when already present.
	resp, body = setupDo(t, ov, owner, "POST", "/ops/setup/authkey", map[string]string{"authkey": "tskey-auth-secret"})
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, `"ok":true`) {
		t.Fatalf("POST /ops/setup/authkey = %d %s", resp.StatusCode, body)
	}
	akPath := PendingAuthKeyPath(cfgPath)
	if info, err := os.Stat(akPath); err != nil {
		t.Fatal(err)
	} else if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("authkey perm = %04o, want 0600", info.Mode().Perm())
	}
	if resp, _ := setupDo(t, ov, owner, "POST", "/ops/setup/authkey", map[string]string{"authkey": "tskey-other"}); resp.StatusCode != http.StatusConflict {
		t.Fatalf("second authkey = %d, want 409", resp.StatusCode)
	}

	// POST /ops/setup/install-line for both linux and windows.
	for _, tc := range []struct {
		os, sha, want string
	}{
		{"linux", shSHA, "curl -fsSL"},
		{"windows", psSHA, "Invoke-WebRequest"},
	} {
		resp, body = setupDo(t, ov, owner, "POST", "/ops/setup/install-line", map[string]string{"os": tc.os})
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("install-line %s = %d %s", tc.os, resp.StatusCode, body)
		}
		var il struct {
			OS        string `json:"os"`
			Line      string `json:"line"`
			ExpiresAt string `json:"expires_at"`
		}
		if err := json.Unmarshal([]byte(body), &il); err != nil {
			t.Fatal(err)
		}
		if il.OS != tc.os || !strings.Contains(il.Line, tc.sha) || !strings.Contains(il.Line, tc.want) {
			t.Fatalf("install-line %s = %+v", tc.os, il)
		}
		if exp, err := time.Parse(time.RFC3339, il.ExpiresAt); err != nil || time.Until(exp) < 23*time.Hour {
			t.Fatalf("install-line expires_at = %q (%v)", il.ExpiresAt, err)
		}
	}

	// Quarantined node joins -> POST /ops/setup/approve/{node_id} moves it to active.
	m2 := pendingNode(fn, "trellis-m-q")
	code, jr := doJoin(t, m2, ov, newKey(t), "", "")
	if code != http.StatusAccepted || jr.Outcome != join.Quarantine {
		t.Fatalf("quarantine join = %d %+v", code, jr)
	}
	resp, body = setupDo(t, ov, owner, "POST", "/ops/setup/approve/"+jr.NodeID, map[string]any{})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("approve = %d %s", resp.StatusCode, body)
	}
	var ap struct {
		OK     bool   `json:"ok"`
		NodeID string `json:"node_id"`
		State  string `json:"state"`
	}
	if err := json.Unmarshal([]byte(body), &ap); err != nil {
		t.Fatal(err)
	}
	if !ap.OK || ap.NodeID != jr.NodeID || ap.State != registry.StateActive {
		t.Fatalf("approve resp = %+v", ap)
	}
	if row, err := ov.rt.reg.GetByID(context.Background(), jr.NodeID); err != nil || row.State != registry.StateActive {
		t.Fatalf("node row after approve = %+v, err=%v", row, err)
	}
	if resp, _ := setupDo(t, ov, owner, "POST", "/ops/setup/approve/no-such-node", map[string]any{}); resp.StatusCode != http.StatusNotFound {
		t.Fatalf("approve missing node = %d, want 404", resp.StatusCode)
	}
}
