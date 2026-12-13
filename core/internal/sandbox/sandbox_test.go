// Tests for package sandbox (docs/spec/01-prd.md E05-S05, docs/spec/03-architecture.md section 3.3,
// docs/spec/05-design.md section 8).
package sandbox

import (
	"errors"
	"runtime"
	"strings"
	"testing"

	"trellis.dev/core/internal/errs"
)

func TestParseConfig(t *testing.T) {
	cfg, err := ParseConfig([]byte(`
schema_version = 1

[linux]
mode = "landlock"
loopback_port_base = 21000
`))
	if err != nil {
		t.Fatalf("ParseConfig: %v", err)
	}
	if cfg.SchemaVersion != 1 {
		t.Errorf("SchemaVersion = %d, want 1", cfg.SchemaVersion)
	}
	if cfg.Linux.Mode != ModeLandlock {
		t.Errorf("Linux.Mode = %q, want %q", cfg.Linux.Mode, ModeLandlock)
	}
	if cfg.Linux.LoopbackPortBase != 21000 {
		t.Errorf("Linux.LoopbackPortBase = %d, want 21000", cfg.Linux.LoopbackPortBase)
	}

	if _, err := ParseConfig([]byte("schema_version = 1\n[linux]\nmode = \"docker\"\n")); err == nil {
		t.Fatal("expected error for invalid linux.mode")
	}
	if _, err := ParseConfig([]byte("schema_version = 1\n[linux]\nloopback_port_base = 70000\n")); err == nil {
		t.Fatal("expected error for invalid loopback_port_base")
	}
}

func TestProbeReturnsReason(t *testing.T) {
	mech := Probe()
	if strings.TrimSpace(mech.Reason) == "" {
		t.Fatalf("Probe().Reason is empty: %+v", mech)
	}
	if runtime.GOOS != "linux" {
		if mech.Name != ModeNone {
			t.Fatalf("non-linux Probe().Name = %q, want %q", mech.Name, ModeNone)
		}
		return
	}
	switch mech.Name {
	case ModeBwrap, ModeLandlock, ModeNone:
	default:
		t.Fatalf("unexpected Probe().Name = %q", mech.Name)
	}
}

func TestWrapRejectsUnavailableOrNonLinux(t *testing.T) {
	view := View{Workspace: "/srv/trellis/ws/coder", Home: "/var/lib/trellis/agents/coder"}
	_, _, err := Wrap(Mechanism{Name: ModeNone, Reason: "disabled"}, view, "/bin/true", nil)
	if err == nil {
		t.Fatal("Wrap(ModeNone) succeeded, want E_UNAVAILABLE")
	}
	var te *errs.Error
	if !errors.As(err, &te) || te.Code != errs.E_UNAVAILABLE {
		t.Fatalf("Wrap(ModeNone) err = %v, want %s", err, errs.E_UNAVAILABLE)
	}
}

// TestParseConfigEdgeLines pins how single edge lines read today, so a parser swap cannot change them.
func TestParseConfigEdgeLines(t *testing.T) {
	cfg := func(mode Mode, port int) Config {
		c := DefaultConfig()
		c.Linux.Mode, c.Linux.LoopbackPortBase = mode, port
		return c
	}
	def := DefaultConfig()
	bwrap := cfg(ModeBwrap, DefaultLoopbackPortBase)
	for _, tc := range []struct {
		name, in string
		want     Config
		wantErr  []string // substrings of the error; nil = the input parses to want
	}{
		{name: "hash in double quotes ignored key", in: `note = "a#b" # c`, want: def},
		{name: "hash in single quotes ignored key", in: `note = 'a#b'`, want: def},
		{name: "escapes in ignored key", in: `note = "a\"b # c\t"`, want: def},
		{name: "literal backslash ignored key", in: `note = 'a\tb # c'`, want: def},
		{name: "comment with no space", in: "[linux]\nmode = \"bwrap\"# c\nloopback_port_base = 21000# c", want: cfg(ModeBwrap, 21000)},
		{name: "comment holds quotes", in: "[linux]\nmode = \"bwrap\" # it's \"x", want: bwrap},
		{name: "literal string mode", in: "[linux]\nmode = 'bwrap'", want: bwrap},
		{name: "unicode escape mode", in: "[linux]\nmode = \"bw\\u0072ap\"", want: bwrap},
		{name: "CRLF", in: "# c\r\nschema_version = 1\r\n\r\n[linux]\r\nmode = \"bwrap\" # c\r\n", want: bwrap},
		{name: "indentation and tabs", in: "\t[linux]\n  mode\t=\t\"bwrap\"  \t\n\t\tloopback_port_base =  21000\t", want: cfg(ModeBwrap, 21000)},
		{name: "no spaces around equals", in: "schema_version=1\n[linux]\nmode=\"bwrap\"", want: bwrap},
		{name: "comment only lines", in: "# c\n  # [linux]\n\t# mode = \"nope\"\n#", want: def},
		{name: "duplicate key last wins", in: "[linux]\nmode = \"landlock\"\nmode = \"bwrap\"\nloopback_port_base = 2000\nloopback_port_base = 3000", want: cfg(ModeBwrap, 3000)},
		{name: "header with trailing comment", in: "[linux] # c\nmode = \"bwrap\"", want: bwrap},
		{name: "header with inner spaces", in: "[ linux ]\nmode = \"bwrap\"", want: bwrap},
		{name: "unknown keys ignored", in: "a = \"s\"\nb = 5\nc = true\n[linux]\nd = \"s\"\ne = 5\nf = false", want: def},
		{name: "windows table ignored", in: "[windows]\nfence = \"wfp\"", want: def},
		{name: "caps table ignored", in: "[caps.default]\nmemory_mb = 4096\npids = 512", want: def},

		{name: "hash kept in mode", in: "[linux]\nmode = \"a#b\" # c", wantErr: []string{"sandbox.toml line 2: ", `"a#b"`}},
		{name: "literal backslash kept in mode", in: "[linux]\nmode = 'a\\b'", wantErr: []string{"sandbox.toml line 2: ", `"a\\b"`}},
		{name: "bad earlier duplicate mode", in: "[linux]\nmode = \"nope\"\nmode = \"auto\"", wantErr: []string{"sandbox.toml line 2: "}},
		{name: "bad earlier duplicate port", in: "[linux]\nloopback_port_base = 1\nloopback_port_base = 3000", wantErr: []string{"sandbox.toml line 2: "}},
		{name: "error line with CRLF", in: "# c\r\n\r\n[linux]\r\nmode = \"nope\"\r\n", wantErr: []string{"sandbox.toml line 4: "}},
		{name: "schema version", in: "# c\nschema_version = 2", wantErr: []string{"sandbox.toml line 2: "}},
	} {
		got, err := ParseConfig([]byte(tc.in))
		if tc.wantErr != nil {
			for _, sub := range tc.wantErr {
				if err == nil || !strings.Contains(err.Error(), sub) {
					t.Errorf("%s: ParseConfig(%q) err = %v, want %q", tc.name, tc.in, err, sub)
				}
			}
			continue
		}
		if err != nil || got != tc.want {
			t.Errorf("%s: ParseConfig(%q) = %+v, %v; want %+v", tc.name, tc.in, got, err, tc.want)
		}
	}
}

// TestParseConfigSharedReader pins the lines that read differently through the shared tomlsub reader.
func TestParseConfigSharedReader(t *testing.T) {
	cfg := func(mode Mode, port int) Config {
		c := DefaultConfig()
		c.Linux.Mode, c.Linux.LoopbackPortBase = mode, port
		return c
	}
	for _, tc := range []struct {
		name, in string
		want     Config
		wantErr  string // substring of the error; "" = the input parses to want
	}{
		{name: "quoted header", in: "[\"linux\"]\nmode = \"bwrap\"", want: cfg(ModeBwrap, DefaultLoopbackPortBase)},
		{name: "schema version with zero fraction", in: "schema_version = 1.0", want: DefaultConfig()},
		{name: "port with underscore", in: "[linux]\nloopback_port_base = 21_000", want: cfg(ModeAuto, 21000)},

		{name: "empty header", in: "# c\n[]", wantErr: "sandbox.toml line 2: "},
		{name: "array of tables", in: "# c\n[[linux]]", wantErr: "sandbox.toml line 2: "},
		{name: "space in header", in: "# c\n[lin ux]", wantErr: "sandbox.toml line 2: "},
		{name: "unterminated header", in: "# c\n[x = 1", wantErr: "sandbox.toml line 2: "},
		{name: "unquoted unknown value", in: "# c\nfoo = bar", wantErr: "sandbox.toml line 2: "},
		{name: "inline table", in: "# c\nx = { a = 1 }", wantErr: "sandbox.toml line 2: "},
		{name: "dotted key", in: "# c\nlinux.mode = \"bwrap\"", wantErr: "sandbox.toml line 2: "},
	} {
		got, err := ParseConfig([]byte(tc.in))
		if tc.wantErr != "" {
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Errorf("%s: ParseConfig(%q) = %+v, %v; want error %q", tc.name, tc.in, got, err, tc.wantErr)
			}
			continue
		}
		if err != nil || got != tc.want {
			t.Errorf("%s: ParseConfig(%q) = %+v, %v; want %+v", tc.name, tc.in, got, err, tc.want)
		}
	}
}
