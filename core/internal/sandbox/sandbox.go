// Package sandbox implements OS sandboxing for agent processes on Linux
// (bwrap with seccomp BPF, and Landlock fallback via trellisd sandbox-exec)
// as specified in docs/spec/01-prd.md (E05-S05), docs/spec/03-architecture.md
// (section 3.3), and docs/spec/05-design.md (section 8, sandbox.toml).
package sandbox

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"

	"trellis.dev/core/internal/errs"
)

// Mode selects the Linux sandbox mechanism (docs/spec/05-design.md section 8, sandbox.toml).
type Mode string

const (
	ModeAuto     Mode = "auto"
	ModeBwrap    Mode = "bwrap"
	ModeLandlock Mode = "landlock"
	ModeNone     Mode = "none"

	// SeccompFD is the inherited file descriptor passed to `bwrap --seccomp`.
	SeccompFD = 3

	// DefaultConfigPath is the default location of sandbox.toml on Linux.
	DefaultConfigPath = "/etc/trellis/sandbox.toml"

	// DefaultLoopbackPortBase is the default loopback port base for per-agent fencing.
	DefaultLoopbackPortBase = 20000
)

// Config holds the parsed fields from sandbox.toml (docs/spec/05-design.md section 8).
type Config struct {
	SchemaVersion int         `json:"schema_version"`
	Linux         LinuxConfig `json:"linux"`
}

// LinuxConfig holds [linux] settings from sandbox.toml.
type LinuxConfig struct {
	Mode             Mode `json:"mode"`
	LoopbackPortBase int  `json:"loopback_port_base"`
}

// DefaultConfig returns the default sandbox.toml settings.
func DefaultConfig() Config {
	return Config{
		SchemaVersion: 1,
		Linux: LinuxConfig{
			Mode:             ModeAuto,
			LoopbackPortBase: DefaultLoopbackPortBase,
		},
	}
}

// ParseConfig parses the subset of TOML used by sandbox.toml.
func ParseConfig(data []byte) (Config, error) {
	cfg := DefaultConfig()
	section := ""
	lines := strings.Split(string(data), "\n")
	for i, raw := range lines {
		line := stripTOMLComment(raw)
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			section = strings.TrimSpace(line[1 : len(line)-1])
			continue
		}
		eq := strings.IndexByte(line, '=')
		if eq < 0 {
			return Config{}, errs.New(errs.EBadRequest, fmt.Sprintf("sandbox.toml line %d: expected key = value", i+1))
		}
		key := strings.TrimSpace(line[:eq])
		val := strings.TrimSpace(line[eq+1:])
		if section != "" {
			key = section + "." + key
		}
		switch key {
		case "schema_version":
			n, err := strconv.Atoi(val)
			if err != nil || n != 1 {
				return Config{}, errs.New(errs.EBadRequest, fmt.Sprintf("sandbox.toml line %d: invalid schema_version %q", i+1, val))
			}
			cfg.SchemaVersion = n
		case "linux.mode":
			s, err := unquoteTOMLString(val)
			if err != nil {
				return Config{}, errs.New(errs.EBadRequest, fmt.Sprintf("sandbox.toml line %d: %v", i+1, err))
			}
			m := Mode(s)
			switch m {
			case ModeAuto, ModeBwrap, ModeLandlock:
				cfg.Linux.Mode = m
			default:
				return Config{}, errs.New(errs.EBadRequest, fmt.Sprintf("sandbox.toml line %d: unsupported linux.mode %q", i+1, s))
			}
		case "linux.loopback_port_base":
			n, err := strconv.Atoi(val)
			if err != nil || n < 1024 || n > 60000 {
				return Config{}, errs.New(errs.EBadRequest, fmt.Sprintf("sandbox.toml line %d: invalid loopback_port_base %q", i+1, val))
			}
			cfg.Linux.LoopbackPortBase = n
		}
	}
	return cfg, nil
}

// LoadConfig reads and parses sandbox.toml from path. If the file does not exist,
// DefaultConfig() is returned with nil error.
func LoadConfig(path string) (Config, error) {
	if strings.TrimSpace(path) == "" {
		return DefaultConfig(), nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return DefaultConfig(), nil
		}
		return Config{}, fmt.Errorf("read sandbox config %q: %w", path, err)
	}
	return ParseConfig(data)
}

func stripTOMLComment(s string) string {
	inQuote := false
	var quoteChar byte
	for i := 0; i < len(s); i++ {
		c := s[i]
		if inQuote {
			if c == '\\' && i+1 < len(s) {
				i++
				continue
			}
			if c == quoteChar {
				inQuote = false
			}
			continue
		}
		if c == '"' || c == '\'' {
			inQuote = true
			quoteChar = c
			continue
		}
		if c == '#' {
			return s[:i]
		}
	}
	return s
}

func unquoteTOMLString(s string) (string, error) {
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		return strconv.Unquote(s)
	}
	if len(s) >= 2 && s[0] == '\'' && s[len(s)-1] == '\'' {
		return s[1 : len(s)-1], nil
	}
	return "", fmt.Errorf("expected quoted string, got %q", s)
}

// View defines the filesystem paths exposed to a sandboxed agent process.
// Binds are extra read-write binds, used for the agent bus socket's directory
// (schema/v1/aux-api.json transport.agent_bus, created by aux; aux recreates the
// socket, so the directory is bound rather than the socket inode).
type View struct {
	Workspace   string
	Home        string
	ReadOnly    []string
	AgentSocket string
	Binds       []string
}

// Mechanism reports the active sandbox mechanism and why the alternative is or is not used.
type Mechanism struct {
	Name           Mode   `json:"mechanism"`
	Reason         string `json:"reason"`
	BwrapOK        bool   `json:"bwrap_ok,omitempty"`
	BwrapReason    string `json:"bwrap_reason,omitempty"`
	LandlockABI    int    `json:"landlock_abi,omitempty"`
	LandlockReason string `json:"landlock_reason,omitempty"`
}

// Probe detects the best available sandbox mechanism on the current host.
func Probe() Mechanism {
	return ProbeMode(ModeAuto)
}

// ProbeMode probes sandbox availability according to the configured mode (auto|bwrap|landlock).
func ProbeMode(mode Mode) Mechanism {
	if mode == "" {
		mode = ModeAuto
	}
	return probeOS(mode)
}

// Wrap returns the sandboxed command line (exe2, args2) that launches exe with args under mech and view.
func Wrap(mech Mechanism, view View, exe string, args []string) (string, []string, error) {
	return wrapOS(mech, view, exe, args)
}

// WrapCommand builds an *exec.Cmd ready to execute the wrapped command, attaching
// the seccomp BPF file descriptor on FD 3 when using bwrap. The caller must close
// the returned io.Closer after the command finishes (or fails to start).
func WrapCommand(mech Mechanism, view View, exe string, args []string) (*exec.Cmd, io.Closer, error) {
	return wrapCommandOS(mech, view, exe, args)
}

// WrapExec returns a command line for mech and view that needs no inherited file
// descriptors, so a supervisor that takes only exe, args and env can start it
// (specs/003-m1-agent-thinks T024). Landlock re-executes selfExe (trellisd)
// `sandbox-exec --landlock ...`; bwrap is started through
// `selfExe sandbox-exec --bwrap-seccomp -- bwrap ...`, which creates the seccomp
// filter pipe itself and hands its descriptor to bwrap --seccomp. An empty selfExe
// means the running executable. ModeAuto is probed first.
func WrapExec(mech Mechanism, view View, selfExe, exe string, args []string) (string, []string, error) {
	if mech.Name == ModeAuto || mech.Name == "" {
		mech = probeOS(ModeAuto)
	}
	exe2, args2, err := wrapOS(mech, view, exe, args)
	if err != nil {
		return "", nil, err
	}
	if strings.TrimSpace(selfExe) == "" {
		self, err := os.Executable()
		if err != nil {
			return "", nil, errs.New(errs.EInternal, fmt.Sprintf("sandbox: resolve self executable: %v", err))
		}
		selfExe = self
	}
	switch mech.Name {
	case ModeBwrap:
		out := append([]string{"sandbox-exec", BwrapSeccompFlag, "--", exe2}, args2...)
		return selfExe, out, nil
	case ModeLandlock:
		return selfExe, args2, nil
	default:
		return "", nil, errs.New(errs.EBadRequest, fmt.Sprintf("sandbox: unknown mechanism %q", mech.Name))
	}
}

// BwrapSeccompFlag is the first `trellisd sandbox-exec` argument of the bwrap trampoline
// built by WrapExec.
const BwrapSeccompFlag = "--bwrap-seccomp"

// ValidateView verifies that view paths are absolute and never expose tailscaled.sock or /run/trellis.
func ValidateView(view View) error {
	if err := validateMountPath("workspace", view.Workspace, false); err != nil {
		return err
	}
	if err := validateMountPath("home", view.Home, false); err != nil {
		return err
	}
	for _, ro := range view.ReadOnly {
		if err := validateMountPath("read_only", ro, false); err != nil {
			return err
		}
	}
	if strings.TrimSpace(view.AgentSocket) != "" {
		if err := validateMountPath("agent_socket", view.AgentSocket, true); err != nil {
			return err
		}
	}
	for _, b := range view.Binds {
		if err := validateBindPath(b); err != nil {
			return err
		}
	}
	return nil
}

// validateBindPath allows the plain mount rules plus one /run/trellis subtree: the aux
// agent-bus directory under /run/trellis/aux/. The core socket directory never is.
func validateBindPath(raw string) error {
	clean := filepath.ToSlash(filepath.Clean(strings.TrimSpace(raw)))
	for _, pre := range []string{"/run/trellis/aux/", "/var/run/trellis/aux/"} {
		if strings.HasPrefix(clean, pre) {
			return validateMountPath("bind", raw, true)
		}
	}
	return validateMountPath("bind", raw, false)
}

func validateMountPath(field, raw string, isAgentSocket bool) error {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return errs.New(errs.EBadRequest, fmt.Sprintf("sandbox: %s path must not be empty", field))
	}
	clean := filepath.ToSlash(filepath.Clean(trimmed))
	if !strings.HasPrefix(clean, "/") {
		return errs.New(errs.EBadRequest, fmt.Sprintf("sandbox: %s path %q must be absolute", field, raw))
	}
	if clean == "/" {
		return errs.New(errs.EForbidden, fmt.Sprintf("sandbox: %s cannot mount root /", field))
	}
	if filepath.Base(clean) == "tailscaled.sock" || strings.Contains(clean, "/tailscaled.sock") {
		return errs.New(errs.EForbidden, fmt.Sprintf("sandbox: %s cannot mount tailscaled.sock (%q)", field, raw))
	}
	if clean == "/run" || clean == "/var/run" || clean == "/run/tailscale" || clean == "/var/run/tailscale" {
		return errs.New(errs.EForbidden, fmt.Sprintf("sandbox: %s cannot mount runtime socket directory %q", field, raw))
	}
	if clean == "/run/trellis" || clean == "/var/run/trellis" {
		return errs.New(errs.EForbidden, fmt.Sprintf("sandbox: %s cannot mount %q directory", field, raw))
	}
	if !isAgentSocket {
		if strings.HasPrefix(clean, "/run/trellis/") || strings.HasPrefix(clean, "/var/run/trellis/") {
			return errs.New(errs.EForbidden, fmt.Sprintf("sandbox: %s cannot mount /run/trellis path %q; use AgentSocket for the agent's own socket", field, raw))
		}
	}
	return nil
}
