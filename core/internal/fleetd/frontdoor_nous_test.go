package fleetd

import (
	"bytes"
	"context"
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/nousauth"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/tailnet"
	"trellis.dev/core/internal/vault"
)

const nousTestAccess = "eyJhbGciOiJIUzI1NiJ9.front-door-access.sig"
const nousTestRefresh = "front-door-refresh-token-42"

// fakeNousPortal answers the device code at once and the token after one authorization_pending.
func fakeNousPortal(t *testing.T) (*httptest.Server, *atomic.Int32) {
	var hits, polls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		switch q.URL.Path {
		case "/api/oauth/device/code":
			_ = json.NewEncoder(w).Encode(map[string]any{"device_code": "dev-fd", "user_code": "WXYZ-1234",
				"verification_uri": "https://portal.example/device", "verification_uri_complete": "https://portal.example/device?code=WXYZ-1234",
				"expires_in": 600, "interval": 1})
		case "/api/oauth/token":
			if polls.Add(1) == 1 {
				w.WriteHeader(400)
				_ = json.NewEncoder(w).Encode(map[string]string{"error": "authorization_pending"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"access_token": nousTestAccess, "refresh_token": nousTestRefresh,
				"token_type": "Bearer", "expires_in": 3600})
		default:
			http.NotFound(w, q)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, &hits
}

func noClearToken(t *testing.T, dirs ...string) {
	t.Helper()
	for _, dir := range dirs {
		_ = filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return nil
			}
			b, _ := os.ReadFile(path)
			if bytes.Contains(b, []byte(nousTestAccess)) || bytes.Contains(b, []byte(nousTestRefresh)) {
				t.Errorf("%s holds a Nous token in clear", path)
			}
			return nil
		})
	}
}

// N1b entry test: the real front door, a fake owner login, the vault and a fake Nous portal.
func TestFrontDoorNousSignIn(t *testing.T) {
	fn := tailnet.NewFakeNet()
	logins := map[string]string{"laptop": "cheng@example.com", "guest": "guest@example.com"}
	ov := s7Overlord(t, fn, func(c *Config) {
		prev := c.NewNode
		c.NewNode = func(tc tailnet.Config) (tailnet.Node, error) {
			n, err := prev(tc)
			if err != nil {
				return nil, err
			}
			return loginTailnetNode{Node: n, logins: logins}, nil
		}
	})
	cfgDir := t.TempDir()
	cfgPath := filepath.Join(cfgDir, "core.toml")
	ov.rt.SetCanvas(Canvas{OwnerLogin: "cheng@example.com", ConfigPath: cfgPath})
	t.Cleanup(func() { canvases.Delete(ov.rt) })
	owner := fn.AddNode(tailnet.Peer{Host: "laptop", Online: true})
	other := fn.AddNode(tailnet.Peer{Host: "guest", Online: true})

	vdir := t.TempDir()
	v, err := vault.Open(vdir)
	if err != nil {
		t.Fatal(err)
	}
	SetProviderBackend(&ProviderBackend{Vault: v})
	t.Cleanup(func() { SetProviderBackend(nil) })
	srv, hits := fakeNousPortal(t)
	nousManagers.Store(ov.rt, &nousauth.Manager{PortalURL: srv.URL, HTTP: srv.Client(),
		Sleep: func(ctx context.Context, _ time.Duration) error { return ctx.Err() }})
	t.Cleanup(func() { nousManagers.Delete(ov.rt) })

	// A non-owner is refused on every route (POSTs carry a JSON body, as the page sends, so the owner check refuses).
	for _, rt := range [][2]string{{"POST", "/ops/setup/nous/start"}, {"GET", "/ops/setup/nous/status"}, {"POST", "/ops/setup/nous/signout"}} {
		var body any
		if rt[0] == "POST" {
			body = struct{}{}
		}
		if resp, _ := setupDo(t, ov, other, rt[0], rt[1], body); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("non-owner %s %s = %d, want 403", rt[0], rt[1], resp.StatusCode)
		}
	}

	// The placeholder written in core.toml turns sign-in off: refused with the plain line and no network call.
	// (With no [nous] client_id at all the default is Hermes's own id, owner change N1d, Cheng 9 Dec.)
	if err := os.WriteFile(cfgPath, []byte("[nous]\nclient_id = \""+nousauth.PlaceholderClientID+"\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	resp, body := setupDo(t, ov, owner, "POST", "/ops/setup/nous/start", struct{}{})
	if resp.StatusCode != http.StatusConflict || !strings.Contains(body, nousauth.NotConfiguredMessage) {
		t.Fatalf("placeholder start = %d %s", resp.StatusCode, body)
	}
	if _, body = setupDo(t, ov, owner, "GET", "/ops/setup/nous/status", nil); !strings.Contains(body, `"state":"not_configured"`) {
		t.Fatalf("placeholder status = %s", body)
	}
	if n := hits.Load(); n != 0 {
		t.Fatalf("portal hit %d times with the placeholder id", n)
	}

	if err := os.WriteFile(cfgPath, []byte("[fleet]\nowner_login = \"cheng@example.com\"\n\n[nous]\nclient_id = \"kheira-test\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	resp, body = setupDo(t, ov, owner, "POST", "/ops/setup/nous/start", struct{}{})
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, `"user_code":"WXYZ-1234"`) || !strings.Contains(body, `"verification_url":"https://portal.example/device?code=WXYZ-1234"`) {
		t.Fatalf("start = %d %s", resp.StatusCode, body)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		_, body = setupDo(t, ov, owner, "GET", "/ops/setup/nous/status", nil)
		if strings.Contains(body, `"state":"signed_in"`) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("status never reached signed_in: %s", body)
		}
		time.Sleep(20 * time.Millisecond)
	}
	if strings.Contains(body, nousTestAccess) || strings.Contains(body, nousTestRefresh) {
		t.Fatalf("status leaks a token: %s", body)
	}
	got, err := v.Use(vault.ScopeNode, nousauth.SecretAccess, "core", "test", "")
	if err != nil || string(got) != nousTestAccess {
		t.Fatalf("vault nous_access = %q, %v", got, err)
	}
	if got, err = v.Use(vault.ScopeNode, nousauth.SecretRefresh, "core", "test", ""); err != nil || string(got) != nousTestRefresh {
		t.Fatalf("vault nous_refresh = %q, %v", got, err)
	}
	noClearToken(t, vdir, cfgDir, ov.dir)

	resp, body = setupDo(t, ov, owner, "POST", "/ops/setup/nous/signout", struct{}{})
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, `"state":"signed_out"`) {
		t.Fatalf("signout = %d %s", resp.StatusCode, body)
	}
	if _, body = setupDo(t, ov, owner, "GET", "/ops/setup/nous/status", nil); !strings.Contains(body, `"state":"signed_out"`) {
		t.Fatalf("status after signout = %s", body)
	}
	if nousauth.SignedIn(v) {
		t.Fatal("vault still holds a live Nous token after sign-out")
	}
}

// On a minion every Nous route answers "sign in on the overlord" (tokens live on the overlord only).
func TestFrontDoorNousMinionRefused(t *testing.T) {
	rt := &Runtime{cfg: Config{Role: realm.RoleMinion}}
	mux := http.NewServeMux()
	rt.nousRoutes(mux)
	for _, r := range [][2]string{{"POST", "/ops/setup/nous/start"}, {"GET", "/ops/setup/nous/status"}, {"POST", "/ops/setup/nous/signout"}} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(r[0], r[1], nil))
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "sign in on the overlord") {
			t.Fatalf("minion %s %s = %d %s", r[0], r[1], rec.Code, rec.Body.String())
		}
	}
}
