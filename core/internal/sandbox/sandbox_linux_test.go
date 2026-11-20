//go:build linux

// Linux unit tests for package sandbox (docs/spec/01-prd.md E05-S05, docs/spec/03-architecture.md section 3.3).
package sandbox

import (
	"bytes"
	"encoding/binary"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"

	"golang.org/x/sys/unix"

	"trellis.dev/core/internal/errs"
)

// evalBPF is a small classic-BPF (cBPF) interpreter for seccomp_data verification.
func evalBPF(t *testing.T, raw []byte, nr uint32, arch uint32, args [6]uint64) uint32 {
	t.Helper()
	if len(raw)%8 != 0 || len(raw) == 0 {
		t.Fatalf("invalid BPF length %d", len(raw))
	}
	var insns []unix.SockFilter
	for i := 0; i < len(raw); i += 8 {
		insns = append(insns, unix.SockFilter{
			Code: binary.LittleEndian.Uint16(raw[i : i+2]),
			Jt:   raw[i+2],
			Jf:   raw[i+3],
			K:    binary.LittleEndian.Uint32(raw[i+4 : i+8]),
		})
	}

	var pkt [64]byte
	binary.LittleEndian.PutUint32(pkt[0:4], nr)
	binary.LittleEndian.PutUint32(pkt[4:8], arch)
	for i := 0; i < 6; i++ {
		binary.LittleEndian.PutUint64(pkt[16+i*8:24+i*8], args[i])
	}

	var acc uint32
	for pc := 0; pc < len(insns); {
		in := insns[pc]
		switch in.Code {
		case unix.BPF_LD | unix.BPF_W | unix.BPF_ABS:
			if int(in.K)+4 > len(pkt) {
				t.Fatalf("out-of-bounds BPF_LD at offset %d", in.K)
			}
			acc = binary.LittleEndian.Uint32(pkt[in.K : in.K+4])
			pc++
		case unix.BPF_JMP | unix.BPF_JEQ | unix.BPF_K:
			if acc == in.K {
				pc += 1 + int(in.Jt)
			} else {
				pc += 1 + int(in.Jf)
			}
		case unix.BPF_JMP | unix.BPF_JSET | unix.BPF_K:
			if (acc & in.K) != 0 {
				pc += 1 + int(in.Jt)
			} else {
				pc += 1 + int(in.Jf)
			}
		case unix.BPF_RET | unix.BPF_K:
			return in.K
		default:
			t.Fatalf("unsupported BPF opcode 0x%x at pc %d", in.Code, pc)
		}
	}
	t.Fatalf("BPF fell off end of program")
	return 0
}

func TestSeccompBPFInterpreter(t *testing.T) {
	raw, err := SeccompBPF()
	if err != nil {
		t.Fatalf("SeccompBPF: %v", err)
	}
	var arch uint32
	switch runtime.GOARCH {
	case "amd64":
		arch = unix.AUDIT_ARCH_X86_64
	case "arm64":
		arch = unix.AUDIT_ARCH_AARCH64
	default:
		t.Skipf("unsupported GOARCH %s", runtime.GOARCH)
	}

	wantDeny := uint32(unix.SECCOMP_RET_ERRNO) | uint32(unix.EPERM)

	denied := []struct {
		name string
		nr   uint32
		arg0 uint64
	}{
		{"ptrace", unix.SYS_PTRACE, 0},
		{"mount", unix.SYS_MOUNT, 0},
		{"mount_setattr", unix.SYS_MOUNT_SETATTR, 0},
		{"kexec_load", unix.SYS_KEXEC_LOAD, 0},
		{"kexec_file_load", unix.SYS_KEXEC_FILE_LOAD, 0},
		{"bpf", unix.SYS_BPF, 0},
		{"keyctl", unix.SYS_KEYCTL, 0},
		{"add_key", unix.SYS_ADD_KEY, 0},
		{"unshare_userns", unix.SYS_UNSHARE, unix.CLONE_NEWUSER},
		{"unshare_userns_multi", unix.SYS_UNSHARE, unix.CLONE_NEWUSER | unix.CLONE_NEWNS},
		{"clone_userns", unix.SYS_CLONE, unix.CLONE_NEWUSER},
	}
	for _, tc := range denied {
		got := evalBPF(t, raw, tc.nr, arch, [6]uint64{tc.arg0})
		if got != wantDeny {
			t.Errorf("%s: got 0x%x, want 0x%x (ERRNO|EPERM)", tc.name, got, wantDeny)
		}
	}

	allowed := []struct {
		name string
		nr   uint32
		arg0 uint64
	}{
		{"read", unix.SYS_READ, 0},
		{"write", unix.SYS_WRITE, 1},
		{"execve", unix.SYS_EXECVE, 0},
		{"unshare_net_only", unix.SYS_UNSHARE, unix.CLONE_NEWNET},
		{"clone_thread", unix.SYS_CLONE, unix.CLONE_VM | unix.CLONE_THREAD},
	}
	for _, tc := range allowed {
		got := evalBPF(t, raw, tc.nr, arch, [6]uint64{tc.arg0})
		if got != unix.SECCOMP_RET_ALLOW {
			t.Errorf("%s: got 0x%x, want SECCOMP_RET_ALLOW (0x%x)", tc.name, got, unix.SECCOMP_RET_ALLOW)
		}
	}

	// Wrong architecture must be killed/rejected.
	wrongArch := uint32(unix.AUDIT_ARCH_I386)
	if got := evalBPF(t, raw, unix.SYS_READ, wrongArch, [6]uint64{}); got == unix.SECCOMP_RET_ALLOW {
		t.Fatalf("wrong arch allowed read, want kill/deny")
	}
}

func TestSeccompKernelChildProcess(t *testing.T) {
	if os.Getenv("TRELLIS_SANDBOX_SECCOMP_CHILD") == "1" {
		if err := ApplySeccomp(); err != nil {
			t.Fatalf("ApplySeccomp: %v", err)
		}
		// Denied syscall: unshare(CLONE_NEWUSER) must fail with EPERM.
		if err := unix.Unshare(unix.CLONE_NEWUSER); !errors.Is(err, unix.EPERM) {
			t.Fatalf("unshare(CLONE_NEWUSER) err = %v, want EPERM", err)
		}
		// Denied syscall: add_key must fail with EPERM.
		if _, err := unix.AddKey("user", "k", []byte("v"), 0); !errors.Is(err, unix.EPERM) {
			t.Fatalf("add_key err = %v, want EPERM", err)
		}
		// Allowed syscall: getpid still works.
		if os.Getpid() <= 0 {
			t.Fatal("invalid pid")
		}
		return
	}

	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(exe, "-test.run=^TestSeccompKernelChildProcess$")
	cmd.Env = append(os.Environ(), "TRELLIS_SANDBOX_SECCOMP_CHILD=1")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("seccomp child failed: %v\n%s", err, string(out))
	}
}

func TestWrapArgvGolden(t *testing.T) {
	origSys := listSystemROPaths
	origBwrap := resolveBwrapExe
	origSelf := resolveSelfExe
	listSystemROPaths = func() []string {
		return []string{"/usr", "/lib", "/lib64", "/bin", "/etc/ssl"}
	}
	resolveBwrapExe = func() string { return "/usr/bin/bwrap" }
	resolveSelfExe = func() (string, error) { return "/opt/trellis/bin/trellisd", nil }
	t.Cleanup(func() {
		listSystemROPaths = origSys
		resolveBwrapExe = origBwrap
		resolveSelfExe = origSelf
	})

	view := View{
		Workspace:   "/srv/trellis/ws/coder",
		Home:        "/var/lib/trellis/agents/coder",
		ReadOnly:    []string{"/var/lib/trellis/aux/a"},
		AgentSocket: "/run/trellis/agent-coder.sock",
	}

	t.Run("bwrap", func(t *testing.T) {
		exe2, args2, err := Wrap(Mechanism{Name: ModeBwrap}, view, "/opt/node/bin/node", []string{"--version"})
		if err != nil {
			t.Fatalf("Wrap(bwrap): %v", err)
		}
		if exe2 != "/usr/bin/bwrap" {
			t.Fatalf("exe2 = %q, want /usr/bin/bwrap", exe2)
		}
		wantArgs := []string{
			"--unshare-all",
			"--share-net",
			"--die-with-parent",
			"--new-session",
			"--proc", "/proc",
			"--dev", "/dev",
			"--tmpfs", "/tmp",
			"--ro-bind", "/usr", "/usr",
			"--ro-bind", "/lib", "/lib",
			"--ro-bind", "/lib64", "/lib64",
			"--ro-bind", "/bin", "/bin",
			"--ro-bind", "/etc/ssl", "/etc/ssl",
			"--ro-bind", "/var/lib/trellis/aux/a", "/var/lib/trellis/aux/a",
			"--bind", "/srv/trellis/ws/coder", "/srv/trellis/ws/coder",
			"--bind", "/var/lib/trellis/agents/coder", "/var/lib/trellis/agents/coder",
			"--bind", "/run/trellis/agent-coder.sock", "/run/trellis/agent-coder.sock",
			"--seccomp", "3",
			"--",
			"/opt/node/bin/node", "--version",
		}
		if !reflect.DeepEqual(args2, wantArgs) {
			t.Fatalf("bwrap args2 mismatch:\ngot:  %q\nwant: %q", args2, wantArgs)
		}
	})

	t.Run("landlock", func(t *testing.T) {
		exe2, args2, err := Wrap(Mechanism{Name: ModeLandlock}, view, "/opt/node/bin/node", []string{"--version"})
		if err != nil {
			t.Fatalf("Wrap(landlock): %v", err)
		}
		if exe2 != "/opt/trellis/bin/trellisd" {
			t.Fatalf("exe2 = %q, want /opt/trellis/bin/trellisd", exe2)
		}
		wantArgs := []string{
			"sandbox-exec",
			"--landlock",
			"--workspace", "/srv/trellis/ws/coder",
			"--home", "/var/lib/trellis/agents/coder",
			"--ro", "/var/lib/trellis/aux/a",
			"--socket", "/run/trellis/agent-coder.sock",
			"--",
			"/opt/node/bin/node", "--version",
		}
		if !reflect.DeepEqual(args2, wantArgs) {
			t.Fatalf("landlock args2 mismatch:\ngot:  %q\nwant: %q", args2, wantArgs)
		}
	})
}

func TestWrapRejectsForbiddenPaths(t *testing.T) {
	base := View{Workspace: "/srv/trellis/ws/coder", Home: "/var/lib/trellis/agents/coder"}
	badViews := []struct {
		name string
		view View
	}{
		{"tailscaled in ro", View{Workspace: base.Workspace, Home: base.Home, ReadOnly: []string{"/run/tailscale/tailscaled.sock"}}},
		{"run trellis dir in ro", View{Workspace: base.Workspace, Home: base.Home, ReadOnly: []string{"/run/trellis"}}},
		{"run trellis child in ro", View{Workspace: base.Workspace, Home: base.Home, ReadOnly: []string{"/run/trellis/agent-other.sock"}}},
		{"run in ro", View{Workspace: base.Workspace, Home: base.Home, ReadOnly: []string{"/run"}}},
		{"var run in ro", View{Workspace: base.Workspace, Home: base.Home, ReadOnly: []string{"/var/run"}}},
		{"tailscaled in socket", View{Workspace: base.Workspace, Home: base.Home, AgentSocket: "/run/tailscale/tailscaled.sock"}},
		{"run trellis dir in socket", View{Workspace: base.Workspace, Home: base.Home, AgentSocket: "/run/trellis"}},
	}
	for _, tc := range badViews {
		t.Run(tc.name, func(t *testing.T) {
			_, _, err := Wrap(Mechanism{Name: ModeBwrap}, tc.view, "/bin/true", nil)
			if err == nil {
				t.Fatalf("expected error for %s", tc.name)
			}
			var te *errs.Error
			if !errors.As(err, &te) || (te.Code != errs.EForbidden && te.Code != errs.EBadRequest) {
				t.Fatalf("unexpected error type %v", err)
			}
		})
	}
}

func TestSandboxExecutionUnprivileged(t *testing.T) {
	if childMode := os.Getenv("TRELLIS_SANDBOX_EXEC_CHILD"); childMode != "" {
		ws := os.Getenv("TRELLIS_WS")
		home := os.Getenv("TRELLIS_HOME")
		if childMode == "landlock" {
			if err := ApplyLandlock(View{Workspace: ws, Home: home}); err != nil {
				t.Fatalf("ApplyLandlock: %v", err)
			}
		}
		if err := os.WriteFile(filepath.Join(ws, "ok.txt"), []byte("hello"), 0o600); err != nil {
			t.Fatalf("write workspace: %v", err)
		}
		if err := os.WriteFile(filepath.Join(home, "home.txt"), []byte("home"), 0o600); err != nil {
			t.Fatalf("write home: %v", err)
		}
		if _, err := os.ReadFile("/etc/shadow"); err == nil {
			t.Fatal("unexpectedly read /etc/shadow")
		}
		if err := unix.Unshare(unix.CLONE_NEWUSER); !errors.Is(err, unix.EPERM) {
			t.Fatalf("unshare(CLONE_NEWUSER) err = %v, want EPERM", err)
		}
		return
	}

	mech := Probe()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}

	if mech.BwrapOK {
		t.Run("bwrap", func(t *testing.T) {
			dir := t.TempDir()
			ws := filepath.Join(dir, "ws")
			home := filepath.Join(dir, "home")
			if err := os.MkdirAll(ws, 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.MkdirAll(home, 0o700); err != nil {
				t.Fatal(err)
			}
			view := View{Workspace: ws, Home: home, ReadOnly: []string{filepath.Dir(exe)}}
			cmd, closer, err := WrapCommand(Mechanism{Name: ModeBwrap}, view, exe, []string{"-test.run=^TestSandboxExecutionUnprivileged$"})
			if err != nil {
				t.Fatalf("WrapCommand: %v", err)
			}
			if closer != nil {
				defer closer.Close()
			}
			cmd.Env = []string{
				"TRELLIS_SANDBOX_EXEC_CHILD=bwrap",
				"TRELLIS_WS=" + ws,
				"TRELLIS_HOME=" + home,
			}
			var out bytes.Buffer
			cmd.Stdout = &out
			cmd.Stderr = &out
			if err := cmd.Run(); err != nil {
				t.Fatalf("bwrap child failed: %v\n%s", err, out.String())
			}
			got, err := os.ReadFile(filepath.Join(ws, "ok.txt"))
			if err != nil || string(got) != "hello" {
				t.Fatalf("workspace file = (%q, %v), want hello", string(got), err)
			}
		})
	}

	if mech.LandlockABI >= 1 {
		t.Run("landlock", func(t *testing.T) {
			dir := t.TempDir()
			ws := filepath.Join(dir, "ws")
			home := filepath.Join(dir, "home")
			outside := filepath.Join(dir, "outside")
			for _, d := range []string{ws, home, outside} {
				if err := os.MkdirAll(d, 0o700); err != nil {
					t.Fatal(err)
				}
			}
			cmd := exec.Command(exe, "-test.run=^TestSandboxExecutionUnprivileged$")
			cmd.Env = append(os.Environ(),
				"TRELLIS_SANDBOX_EXEC_CHILD=landlock",
				"TRELLIS_WS="+ws,
				"TRELLIS_HOME="+home,
			)
			out, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("landlock child failed: %v\n%s", err, string(out))
			}
			if !strings.Contains(string(out), "PASS") {
				t.Fatalf("unexpected child output: %s", string(out))
			}
		})
	}
}
