package egress_test

import (
	"fmt"
	"net/url"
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

// TestParseEdgeLines pins how single edge lines read today, so a parser swap cannot change them.
func TestParseEdgeLines(t *testing.T) {
	const head = "[profile.a]\nbase_url = \"https://x\"\n"
	show := func(p *egress.Profile) string {
		return fmt.Sprintf("url=%s secret=%q header=%q scheme=%q timeout=%d agents=%q model=%v provider=%q",
			p.BaseURL, p.Secret, p.Header, p.Scheme, p.TimeoutS, strings.Join(p.Agents, "|"), p.Model, p.Provider)
	}
	base := egress.Profile{TimeoutS: egress.DefaultTimeoutS}
	with := func(f func(p *egress.Profile)) egress.Profile {
		p := base
		p.BaseURL = &url.URL{Scheme: "https", Host: "x"}
		f(&p)
		return p
	}
	plain := with(func(*egress.Profile) {})
	scheme := func(s string) egress.Profile { return with(func(p *egress.Profile) { p.Scheme = s }) }
	for _, tc := range []struct {
		name, in string
		want     egress.Profile
		wantErr  string // substring of the error; "" = the input parses to want
	}{
		{name: "hash in double quotes", in: head + `scheme = "a#b" # c`, want: scheme("a#b")},
		{name: "hash in single quotes", in: head + `scheme = 'a#b'`, want: scheme("a#b")},
		{name: "hash in single quotes then comment", in: head + `scheme = 'a#b' # c`, want: scheme("a#b")},
		{name: "comment with no space", in: head + `scheme = "v"# c`, want: scheme("v")},
		{name: "comment with no space after int", in: head + `timeout_s = 7# c`, want: with(func(p *egress.Profile) { p.TimeoutS = 7 })},
		{name: "comment holds quotes", in: head + `scheme = "v" # it's "x`, want: scheme("v")},
		{name: "escaped quote", in: head + `scheme = "a\"b # c"`, want: scheme(`a"b # c`)},
		{name: "escaped tab", in: head + `scheme = "a\tb"`, want: scheme("a\tb")},
		{name: "escaped backslash", in: head + `scheme = "a\\" # c`, want: scheme(`a\`)},
		{name: "literal backslash", in: head + `scheme = 'a\tb'`, want: scheme(`a\tb`)},
		{name: "CRLF", in: "[profile.a]\r\n# c\r\n\r\nbase_url = \"https://x\"\r\nscheme = \"v\" # c\r\n", want: scheme("v")},
		{name: "indentation and tabs", in: "\t[profile.a]\n  base_url\t=\t\"https://x\"\n\t\tscheme =  \"v\"  \t\n", want: scheme("v")},
		{name: "no spaces around equals", in: "[profile.a]\nbase_url=\"https://x\"\nscheme=\"v\"", want: scheme("v")},
		{name: "comment only lines", in: "# c\n  # [profile.z]\n" + head + "\t# scheme = \"no\"\n#", want: plain},
		{name: "empty agents", in: head + `agents = []`, want: plain},
		{name: "mixed quotes and trailing comma", in: head + `agents = ["a", 'b',] # c`, want: with(func(p *egress.Profile) { p.Agents = []string{"a", "b"} })},
		{name: "duplicate key last wins", in: head + "scheme = \"one\"\nscheme = \"two\"", want: scheme("two")},
		{name: "header with trailing comment", in: "[profile.a] # c\nbase_url = \"https://x\"", want: plain},
		{name: "header with inner spaces", in: "[ profile.a ]\nbase_url = \"https://x\"", want: plain},

		{name: "bad earlier duplicate", in: head + "timeout_s = 0\ntimeout_s = 5", wantErr: "egress.toml line 3: "},
		{name: "bad earlier duplicate string", in: head + "scheme = bare\nscheme = \"v\"", wantErr: "egress.toml line 3: "},
		{name: "error line with CRLF", in: "# c\r\n\r\n[profile.a]\r\nnope = \"v\"\r\n", wantErr: "egress.toml line 4: "},
		{name: "duplicate profile", in: head + "[profile.a]\nbase_url = \"https://y\"", wantErr: "egress.toml line 3: "},
		{name: "duplicate empty profile", in: "[profile.a]\n[profile.a]", wantErr: "egress.toml line 2: "},
		{name: "duplicate empty profile after full", in: head + "[profile.a]", wantErr: "egress.toml line 3: "},
	} {
		ps, err := egress.Parse([]byte(tc.in))
		if tc.wantErr != "" {
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Errorf("%s: Parse(%q) err = %v, want %q", tc.name, tc.in, err, tc.wantErr)
			}
			continue
		}
		if err != nil || len(ps) != 1 || ps["a"] == nil {
			t.Errorf("%s: Parse(%q) = %v, %v", tc.name, tc.in, ps, err)
			continue
		}
		if got, want := show(ps["a"]), show(&tc.want); got != want {
			t.Errorf("%s: Parse(%q)\n got %s\nwant %s", tc.name, tc.in, got, want)
		}
	}
}

// TestParseSharedReader pins the lines that read differently through the shared tomlsub reader.
func TestParseSharedReader(t *testing.T) {
	const head = "[profile.a]\nbase_url = \"https://x\"\n"
	for _, tc := range []struct {
		name, in string
		check    func(p *egress.Profile) bool // nil = the input is rejected
		wantErr  string
	}{
		{name: "multi-line agents", in: head + "agents = [\n  \"a\", # c\n  \"b\",\n]",
			check: func(p *egress.Profile) bool { return len(p.Agents) == 2 && p.Agents[0] == "a" && p.Agents[1] == "b" }},
		{name: "comma inside an agent", in: head + `agents = ["a,b"]`,
			check: func(p *egress.Profile) bool { return len(p.Agents) == 1 && p.Agents[0] == "a,b" }},
		{name: "double comma", in: head + `agents = ["a",,"b"]`, wantErr: "egress.toml line 3: "},
		{name: "only comma", in: head + `agents = [,]`, wantErr: "egress.toml line 3: "},
		{name: "model number", in: head + `model = 1`, wantErr: "egress.toml line 3: "},
		{name: "model upper case", in: head + `model = TRUE`, wantErr: "egress.toml line 3: "},
		{name: "timeout with underscore", in: head + `timeout_s = 1_000`,
			check: func(p *egress.Profile) bool { return p.TimeoutS == 1000 }},
		{name: "timeout with zero fraction", in: head + `timeout_s = 120.0`,
			check: func(p *egress.Profile) bool { return p.TimeoutS == 120 }},
		{name: "multi-line string secret", in: head + "header = \"h\"\nsecret = \"\"\"x\"\"\"",
			check: func(p *egress.Profile) bool { return p.Secret == "x" }},
		{name: "quote inside literal secret", in: head + "header = \"h\"\nsecret = 'a'b'", wantErr: "egress.toml line 4: "},
		{name: "spaces around header dot", in: "[profile . a]\nbase_url = \"https://x\"",
			check: func(p *egress.Profile) bool { return p.Name == "a" }},
		{name: "quoted header part", in: "[profile.\"a\"]\nbase_url = \"https://x\"",
			check: func(p *egress.Profile) bool { return p.Name == "a" }},
	} {
		ps, err := egress.Parse([]byte(tc.in))
		if tc.check == nil {
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Errorf("%s: Parse(%q) err = %v, want %q", tc.name, tc.in, err, tc.wantErr)
			}
			continue
		}
		if err != nil || len(ps) != 1 || ps["a"] == nil || !tc.check(ps["a"]) {
			t.Errorf("%s: Parse(%q) = %+v, %v", tc.name, tc.in, ps["a"], err)
		}
	}
}
