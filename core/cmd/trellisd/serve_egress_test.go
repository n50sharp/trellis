package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/vault"
)

// R30 regression test: both the overlord front-door path (fleetd.SetupProvider) and the minion core RPC
// (provider.setup) store/rotate a new key in the node vault so the live egress.Handler uses it immediately
// for the next model call and live model list refresh with no restart, while an empty key keeps the old
// key (including legacy "<provider>" secrets). Keys never appear in any response.
func TestProviderSetupEgressLiveAndEmptyKeepsOld(t *testing.T) {
	var mu sync.Mutex
	var gotAuth []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		gotAuth = append(gotAuth, r.Method+" "+r.URL.Path+" "+r.Header.Get("Authorization"))
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/v1/models") {
			_, _ = w.Write([]byte(`{"data":[{"id":"deepseek/deepseek-v4-flash-0731"}]}`))
			return
		}
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"ok"}}]}`))
	}))
	defer upstream.Close()

	dir := t.TempDir()
	coreCfg := filepath.Join(dir, "core.toml")
	if err := os.WriteFile(coreCfg, []byte("[prototype]\nopen = true\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	egressPath := filepath.Join(dir, "egress.toml")
	v, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	srv := &api.Server{}
	h, err := serveEgress(srv, egressPath, coreCfg, nil, v)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { fleetd.SetProviderBackend(nil) })

	callEgress := func(method, path string) {
		t.Helper()
		req := httptest.NewRequest(method, path, nil)
		req = req.WithContext(api.WithPrincipal(req.Context(), "aux", api.Peer{}))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s %s = %d %s", method, path, rec.Code, rec.Body.String())
		}
	}

	b := providerBackend(v, h, egressPath)
	// 1. Overlord / SetupProvider: new key -> egress uses it immediately for model call & /v1/models, no restart.
	res, err := fleetd.SetupProvider(b, "owner", fleetd.ProviderSetupInput{
		Provider: "nous", BaseURL: upstream.URL + "/v1", API: "openai-completions", Model: "m1", Key: "sk-overlord-1",
	})
	if err != nil || !res.OK || !res.KeySet {
		t.Fatalf("SetupProvider(new) = %+v, %v", res, err)
	}
	callEgress(http.MethodPost, "/egress/nous/v1/chat/completions")
	callEgress(http.MethodGet, "/egress/nous/v1/models")

	// 2. Empty key -> old key unchanged, egress still uses sk-overlord-1.
	res, err = fleetd.SetupProvider(b, "owner", fleetd.ProviderSetupInput{
		Provider: "nous", BaseURL: upstream.URL + "/v1", API: "openai-completions", Model: "m2", Key: "   ",
	})
	if err != nil || !res.OK || !res.KeySet {
		t.Fatalf("SetupProvider(empty) = %+v, %v", res, err)
	}
	callEgress(http.MethodPost, "/egress/nous/v1/chat/completions")

	// 3. Minion core RPC provider.setup: rotate to sk-minion-2 -> egress uses it immediately; empty keeps it.
	handler := providerSetupHandler(b)
	raw1, _ := json.Marshal(fleetd.ProviderSetupInput{
		Provider: "nous", BaseURL: upstream.URL + "/v1", API: "openai-completions", Model: "m1", Key: "sk-minion-2",
	})
	out1, e := handler(context.Background(), "aux", raw1)
	if e != nil {
		t.Fatalf("provider.setup(rotate): %v", e)
	}
	enc1, _ := json.Marshal(out1)
	if strings.Contains(string(enc1), "sk-minion-2") || !bytes.Contains(enc1, []byte(`"key_set":true`)) {
		t.Fatalf("provider.setup response = %s", enc1)
	}
	callEgress(http.MethodPost, "/egress/nous/v1/chat/completions")
	callEgress(http.MethodGet, "/egress/nous/v1/models")

	rawEmpty, _ := json.Marshal(fleetd.ProviderSetupInput{
		Provider: "nous", BaseURL: upstream.URL + "/v1", API: "openai-completions", Model: "m1",
	})
	if _, e := handler(context.Background(), "aux", rawEmpty); e != nil {
		t.Fatalf("provider.setup(empty): %v", e)
	}
	callEgress(http.MethodGet, "/egress/nous/v1/models")

	mu.Lock()
	want := []string{
		"POST /v1/chat/completions Bearer sk-overlord-1",
		"GET /v1/models Bearer sk-overlord-1",
		"POST /v1/chat/completions Bearer sk-overlord-1",
		"POST /v1/chat/completions Bearer sk-minion-2",
		"GET /v1/models Bearer sk-minion-2",
		"GET /v1/models Bearer sk-minion-2",
	}
	if len(gotAuth) != len(want) {
		mu.Unlock()
		t.Fatalf("upstream calls = %v, want %v", gotAuth, want)
	}
	for i := range want {
		if gotAuth[i] != want[i] {
			t.Errorf("call[%d] = %q, want %q", i, gotAuth[i], want[i])
		}
	}
	mu.Unlock()

	// 4. Legacy "<provider>" secret + empty key keeps the legacy secret and egress uses it.
	dir2 := t.TempDir()
	v2, err := vault.Open(dir2)
	if err != nil {
		t.Fatal(err)
	}
	if err := v2.Put(vault.ScopeNode, "nous", []byte("sk-legacy-99"), "install"); err != nil {
		t.Fatal(err)
	}
	srv2 := &api.Server{}
	h2, err := serveEgress(srv2, filepath.Join(dir2, "egress.toml"), coreCfg, nil, v2)
	if err != nil {
		t.Fatal(err)
	}
	b2 := providerBackend(v2, h2, filepath.Join(dir2, "egress.toml"))
	res2, err := fleetd.SetupProvider(b2, "owner", fleetd.ProviderSetupInput{
		Provider: "nous", BaseURL: upstream.URL + "/v1", API: "openai-completions", Model: "m1",
	})
	if err != nil || !res2.KeySet {
		t.Fatalf("legacy empty SetupProvider = %+v, %v", res2, err)
	}
	mu.Lock()
	gotAuth = nil
	mu.Unlock()
	req := httptest.NewRequest(http.MethodGet, "/egress/nous/v1/models", nil)
	req = req.WithContext(api.WithPrincipal(req.Context(), "aux", api.Peer{}))
	rec := httptest.NewRecorder()
	h2.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("legacy egress = %d %s", rec.Code, rec.Body.String())
	}
	mu.Lock()
	defer mu.Unlock()
	if len(gotAuth) != 1 || gotAuth[0] != "GET /v1/models Bearer sk-legacy-99" {
		t.Fatalf("legacy upstream auth = %v", gotAuth)
	}
}
