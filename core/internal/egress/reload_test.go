package egress_test

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"trellis.dev/core/internal/egress"
)

// T193: UpsertProfile keeps other sections and replaces its own; SetProfiles serves a new profile without a restart.
func TestUpsertProfileAndHotReload(t *testing.T) {
	var gotAuth atomic.Value
	e := newEnv(t, "agent:coder", anthropicProfile, func(w http.ResponseWriter, r *http.Request) {
		gotAuth.Store(r.Header.Get("Authorization"))
	})
	path := filepath.Join(t.TempDir(), "egress.toml")
	if err := os.WriteFile(path, []byte(anthropicProfile), 0o600); err != nil {
		t.Fatal(err)
	}
	mk := func(base string) *egress.Profile {
		ps, err := egress.Parse([]byte("[profile.nous]\nbase_url = \"" + base + "\"\nsecret = \"anthropic\"\nheader = \"Authorization\"\nscheme = \"Bearer\"\n"))
		if err != nil {
			t.Fatal(err)
		}
		p := ps["nous"]
		p.Model, p.Provider, p.TimeoutS = true, "nous", 120
		return p
	}
	for _, b := range []string{"https://api.trellis.internal/a", "https://api.trellis.internal/b"} {
		if err := egress.UpsertProfile(path, mk(b)); err != nil {
			t.Fatal(err)
		}
	}
	raw, _ := os.ReadFile(path)
	if strings.Count(string(raw), "[profile.nous]") != 1 || !strings.HasPrefix(string(raw), anthropicProfile) {
		t.Fatalf("egress.toml after two upserts:\n%s", raw)
	}
	ps, err := egress.Load(path)
	if err != nil || ps["nous"].BaseURL.Path != "/b" || ps["anthropic"] == nil {
		t.Fatalf("Load: %v %+v", err, ps)
	}
	resp := e.do("GET", "/egress/nous/x", nil, "")
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("before reload = %d, want 404", resp.StatusCode)
	}
	e.h.SetProfiles(ps)
	resp = e.do("GET", "/egress/nous/x", nil, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("after reload = %d, want 200", resp.StatusCode)
	}
	if got, _ := gotAuth.Load().(string); got != "Bearer "+testSecret {
		t.Fatalf("upstream Authorization = %q, want the vault value injected", got)
	}
}
