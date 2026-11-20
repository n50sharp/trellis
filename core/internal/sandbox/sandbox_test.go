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
	if !errors.As(err, &te) || te.Code != errs.EUnavailable {
		t.Fatalf("Wrap(ModeNone) err = %v, want %s", err, errs.EUnavailable)
	}
}
