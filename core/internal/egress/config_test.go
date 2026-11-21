package egress_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/egress"
)

func TestParseProfiles(t *testing.T) {
	ps, err := egress.Parse([]byte(`
# comment
[profile.anthropic]
base_url = "https://api.anthropic.com" # trailing comment
secret = "anthropic"
header = "x-api-key"
scheme = ""
timeout_s = 120
agents = ["a", 'b']

[profile.web]
base_url = "https://example.org/api"
agents = []
`))
	if err != nil {
		t.Fatal(err)
	}
	a := ps["anthropic"]
	if a == nil || a.BaseURL.Host != "api.anthropic.com" || a.Secret != "anthropic" || a.Header != "x-api-key" ||
		a.TimeoutS != 120 || strings.Join(a.Agents, ",") != "a,b" {
		t.Fatalf("anthropic = %+v", a)
	}
	if w := ps["web"]; w == nil || w.TimeoutS != egress.DefaultTimeoutS || len(w.Agents) != 0 || w.Secret != "" {
		t.Fatalf("web = %+v", w)
	}
}

func TestParseRejects(t *testing.T) {
	for _, bad := range []string{
		"base_url = \"https://x\"", // outside a table
		"[other]\n",                // unknown table
		"[profile.Bad]\nbase_url = \"https://x\"",                                      // bad name
		"[profile.a]\nbase_url = \"ftp://x\"",                                          // scheme
		"[profile.a]\nbase_url = \"https://u:p@x\"",                                    // userinfo
		"[profile.a]\nsecret = \"s\"",                                                  // no base_url
		"[profile.a]\nbase_url = \"https://x\"\nsecret = \"s\"",                        // secret without header
		"[profile.a]\nbase_url = \"https://x\"\ntimeout_s = 0",                         // timeout range
		"[profile.a]\nbase_url = \"https://x\"\nmethods = [\"GET\"]",                   // unknown key
		"[profile.a]\nbase_url = \"https://x\"\n[profile.a]\nbase_url = \"https://y\"", // duplicate
		"[profile.a]\nbase_url = https://x",                                            // unquoted
	} {
		if _, err := egress.Parse([]byte(bad)); err == nil {
			t.Errorf("Parse accepted %q", bad)
		}
	}
}

func TestLoadMissingFileIsEmpty(t *testing.T) {
	ps, err := egress.Load(filepath.Join(t.TempDir(), "egress.toml"))
	if err != nil || len(ps) != 0 {
		t.Fatalf("Load missing = %v, %v", ps, err)
	}
	p := filepath.Join(t.TempDir(), "egress.toml")
	if err := os.WriteFile(p, []byte("[profile.x]\nbase_url = \"https://x.trellis.internal\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if ps, err := egress.Load(p); err != nil || ps["x"] == nil {
		t.Fatalf("Load = %v, %v", ps, err)
	}
	if egress.DefaultPath() == "" {
		t.Fatal("no default path")
	}
}
