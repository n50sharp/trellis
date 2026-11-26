package fleetd

import (
	"net/http"
	"net/url"
	"strings"
	"sync"
	"testing"

	"trellis.dev/core/internal/tailnet"
	"trellis.dev/core/internal/vault"
)

// T193 entry test: the real front door mux, a fake owner login, the vault and the profile writer behind the route.
func TestFrontDoorProviderSetup(t *testing.T) {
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
	ov.rt.SetCanvas(Canvas{OwnerLogin: "cheng@example.com"})
	t.Cleanup(func() { canvases.Delete(ov.rt) })
	owner := fn.AddNode(tailnet.Peer{Host: "laptop", Online: true})
	other := fn.AddNode(tailnet.Peer{Host: "guest", Online: true})

	v, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	profiles := map[string]string{}
	SetProviderBackend(&ProviderBackend{Vault: v,
		Upsert: func(name string, u *url.URL, secret, header, scheme string) error {
			mu.Lock()
			defer mu.Unlock()
			profiles[name] = u.String() + "|" + secret + "|" + header + "|" + scheme
			return nil
		},
		Show: func(name string) (string, string, error) {
			mu.Lock()
			defer mu.Unlock()
			if name == "" {
				name = "nous"
			}
			return name, strings.SplitN(profiles[name], "|", 2)[0], nil
		}})
	t.Cleanup(func() { SetProviderBackend(nil) })

	const secret = "sk-test-secret-123"
	in := map[string]string{"provider": "nous", "base_url": "https://llm.example.test/v1", "api": "chat", "model": "m1", "key": secret}
	if resp, _ := setupDo(t, ov, other, "POST", "/ops/setup/provider", in); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("non-owner = %d, want 403", resp.StatusCode)
	}
	resp, body := setupDo(t, ov, owner, "POST", "/ops/setup/provider", in)
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, `"key_set":true`) || strings.Contains(body, "sk-test") {
		t.Fatalf("POST provider = %d %s", resp.StatusCode, body)
	}
	got, err := v.Use(vault.ScopeNode, "provider.nous", "core", "test", "")
	if err != nil || string(got) != secret {
		t.Fatalf("vault key = %q, %v", got, err)
	}
	if p := profiles["nous"]; p != "https://llm.example.test/v1|provider.nous|Authorization|Bearer" {
		t.Fatalf("profile = %q", p)
	}
	// A second call without a key keeps the stored key and changes the profile.
	in2 := map[string]string{"provider": "nous", "base_url": "https://llm2.example.test", "api": "chat", "model": "m2"}
	if resp, body = setupDo(t, ov, owner, "POST", "/ops/setup/provider", in2); resp.StatusCode != http.StatusOK || !strings.Contains(body, `"key_set":true`) {
		t.Fatalf("keyless POST = %d %s", resp.StatusCode, body)
	}
	if got, _ = v.Use(vault.ScopeNode, "provider.nous", "core", "test", ""); string(got) != secret {
		t.Fatalf("key lost after keyless call: %q", got)
	}
	// Rotate with a new key.
	in["key"] = "sk-test-rotated"
	if resp, _ = setupDo(t, ov, owner, "POST", "/ops/setup/provider", in); resp.StatusCode != http.StatusOK {
		t.Fatalf("rotate = %d", resp.StatusCode)
	}
	if got, _ = v.Use(vault.ScopeNode, "provider.nous", "core", "test", ""); string(got) != "sk-test-rotated" {
		t.Fatalf("rotated key = %q", got)
	}
	resp, body = setupDo(t, ov, owner, "GET", "/ops/setup/provider", nil)
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, `"provider":"nous"`) || !strings.Contains(body, `"key_set":true`) || strings.Contains(body, "sk-test") {
		t.Fatalf("GET provider = %d %s", resp.StatusCode, body)
	}
	if resp, _ = setupDo(t, ov, owner, "POST", "/ops/setup/provider", map[string]string{"provider": "x", "base_url": "ftp://bad"}); resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("bad base_url = %d, want 400", resp.StatusCode)
	}
}

// A key stored before the Welcome page (node secret "<provider>") stays in use after a keyless Welcome call.
func TestFrontDoorProviderLegacyKey(t *testing.T) {
	fn := tailnet.NewFakeNet()
	logins := map[string]string{"laptop": "cheng@example.com"}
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
	ov.rt.SetCanvas(Canvas{OwnerLogin: "cheng@example.com"})
	t.Cleanup(func() { canvases.Delete(ov.rt) })
	owner := fn.AddNode(tailnet.Peer{Host: "laptop", Online: true})
	v, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := v.Put(vault.ScopeNode, "nous", []byte("legacy-key"), "test"); err != nil {
		t.Fatal(err)
	}
	var gotSecret, gotBase string
	SetProviderBackend(&ProviderBackend{Vault: v,
		Upsert: func(name string, u *url.URL, secret, header, scheme string) error {
			gotSecret, gotBase = secret, u.String()
			return nil
		},
		Show: func(name string) (string, string, error) { return "nous", "https://llm.example.test/v1", nil }})
	t.Cleanup(func() { SetProviderBackend(nil) })
	in := map[string]string{"provider": "nous", "base_url": "https://llm.example.test/v1", "api": "openai-completions", "model": "m1"}
	resp, body := setupDo(t, ov, owner, "POST", "/ops/setup/provider", in)
	if gotBase != "https://llm.example.test" {
		t.Fatalf("openai-completions profile base = %q, want the /v1 suffix dropped (the adapter sends /v1/chat/completions)", gotBase)
	}
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, `"key_set":true`) || gotSecret != "nous" {
		t.Fatalf("keyless POST with a legacy key = %d %s secret=%q (want the legacy name kept)", resp.StatusCode, body, gotSecret)
	}
	if resp, body = setupDo(t, ov, owner, "GET", "/ops/setup/provider", nil); !strings.Contains(body, `"key_set":true`) {
		t.Fatalf("GET = %d %s, want key_set true for the legacy key", resp.StatusCode, body)
	}
	// A key typed on the page moves the profile to provider.<name>.
	in["key"] = "new-key"
	if resp, _ = setupDo(t, ov, owner, "POST", "/ops/setup/provider", in); resp.StatusCode != http.StatusOK || gotSecret != "provider.nous" {
		t.Fatalf("POST with a key = %d secret=%q, want provider.nous", resp.StatusCode, gotSecret)
	}
}
