//go:build linux

// Linux unit tests for package sandbox (docs/spec/01-prd.md E05-S05, docs/spec/03-architecture.md section 3.3).
package sandbox

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"unsafe"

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
	if got := evalBPF(t, raw, unix.SYS_IOCTL, arch, [6]uint64{0, unix.TIOCSTI}); got != wantDeny {
		t.Errorf("ioctl(TIOCSTI): got 0x%x, want deny", got)
	}
	if got := evalBPF(t, raw, unix.SYS_IOCTL, arch, [6]uint64{1, unix.TCGETS}); got != unix.SECCOMP_RET_ALLOW {
		t.Errorf("ioctl(TCGETS): got 0x%x, want allow", got)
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
		Binds:       []string{"/run/trellis/aux/bus"},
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
			"--bind", "/run/trellis/aux/bus", "/run/trellis/aux/bus",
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
			"--bind", "/run/trellis/aux/bus",
			"--",
			"/opt/node/bin/node", "--version",
		}
		if !reflect.DeepEqual(args2, wantArgs) {
			t.Fatalf("landlock args2 mismatch:\ngot:  %q\nwant: %q", args2, wantArgs)
		}
	})

	t.Run("wrapexec bwrap", func(t *testing.T) {
		exe2, args2, err := WrapExec(Mechanism{Name: ModeBwrap}, view, "/opt/trellis/bin/trellisd", "/opt/node/bin/node", []string{"a.js"})
		if err != nil {
			t.Fatalf("WrapExec(bwrap): %v", err)
		}
		if exe2 != "/opt/trellis/bin/trellisd" {
			t.Fatalf("exe2 = %q", exe2)
		}
		want := []string{"sandbox-exec", BwrapSeccompFlag, "--", "/usr/bin/bwrap"}
		if !reflect.DeepEqual(args2[:4], want) {
			t.Fatalf("args2 prefix = %q, want %q", args2[:4], want)
		}
		if got := args2[len(args2)-3:]; !reflect.DeepEqual(got, []string{"--", "/opt/node/bin/node", "a.js"}) {
			t.Fatalf("args2 tail = %q", got)
		}
	})

	t.Run("wrapexec landlock", func(t *testing.T) {
		exe2, args2, err := WrapExec(Mechanism{Name: ModeLandlock}, view, "/usr/local/bin/trellisd", "/opt/node/bin/node", nil)
		if err != nil {
			t.Fatalf("WrapExec(landlock): %v", err)
		}
		if exe2 != "/usr/local/bin/trellisd" || args2[0] != "sandbox-exec" || args2[1] != "--landlock" {
			t.Fatalf("WrapExec(landlock) = %q %q", exe2, args2)
		}
	})

	t.Run("wrapexec none", func(t *testing.T) {
		if _, _, err := WrapExec(Mechanism{Name: ModeNone, Reason: "off"}, view, "/x", "/opt/node/bin/node", nil); err == nil {
			t.Fatal("WrapExec(none) succeeded")
		}
	})
}

func TestBindsValidation(t *testing.T) {
	base := View{Workspace: "/srv/trellis/ws/coder", Home: "/var/lib/trellis/agents/coder"}
	for _, ok := range []string{"/run/trellis/aux/bus", "/srv/other"} {
		v := base
		v.Binds = []string{ok}
		if err := ValidateView(v); err != nil {
			t.Errorf("bind %q rejected: %v", ok, err)
		}
	}
	for _, bad := range []string{"/run/trellis", "/run/trellis/core", "/run/trellis/core/agent-x.sock", "/run", "/", "relative", "/run/tailscale/tailscaled.sock", "/run/trellis/aux/../core"} {
		v := base
		v.Binds = []string{bad}
		if err := ValidateView(v); err == nil {
			t.Errorf("bind %q accepted", bad)
		}
	}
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
			if !errors.As(err, &te) || (te.Code != errs.E_FORBIDDEN && te.Code != errs.E_BAD_REQUEST) {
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

// TestMain lets the test binary stand in for trellisd: `<test> sandbox-exec ...` runs
// the sandbox-exec helper exactly as cmd/trellisd does.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == "sandbox-exec" {
		if err := ExecLandlock(os.Args[2:]); err != nil {
			fmt.Fprintf(os.Stderr, "sandbox-exec: %v\n", err)
		}
		os.Exit(1)
	}
	os.Exit(m.Run())
}

// TestWrapExecRunsUnprivileged starts the test binary through WrapExec's command line
// (bwrap via the --bwrap-seccomp trampoline, and Landlock) with no extra descriptors and
// checks the view: workspace and the extra bind are writable, seccomp is loaded
// (TIOCSTI and CLONE_NEWUSER give EPERM), /etc/shadow is unreadable.
func TestWrapExecRunsUnprivileged(t *testing.T) {
	if os.Getenv("TRELLIS_WRAPEXEC_CHILD") == "1" {
		ws, bind := os.Getenv("TRELLIS_WS"), os.Getenv("TRELLIS_BIND")
		if err := os.WriteFile(filepath.Join(ws, "ok.txt"), []byte("ws"), 0o600); err != nil {
			t.Fatalf("write workspace: %v", err)
		}
		if err := os.WriteFile(filepath.Join(bind, "bind.txt"), []byte("bind"), 0o600); err != nil {
			t.Fatalf("write bind: %v", err)
		}
		if _, err := os.ReadFile("/etc/shadow"); err == nil {
			t.Fatal("unexpectedly read /etc/shadow")
		}
		var c byte = 'x'
		if _, _, e := unix.Syscall(unix.SYS_IOCTL, 0, uintptr(unix.TIOCSTI), uintptr(unsafe.Pointer(&c))); e != unix.EPERM {
			t.Fatalf("ioctl(TIOCSTI) errno = %v, want EPERM", e)
		}
		if err := unix.Unshare(unix.CLONE_NEWUSER); !errors.Is(err, unix.EPERM) {
			t.Fatalf("unshare(CLONE_NEWUSER) err = %v, want EPERM", err)
		}
		fmt.Println("CHILD-OK")
		return
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	mech := Probe()
	var modes []Mode
	if mech.BwrapOK {
		modes = append(modes, ModeBwrap)
	}
	if mech.LandlockABI >= 1 {
		modes = append(modes, ModeLandlock)
	}
	if len(modes) == 0 {
		t.Skipf("no sandbox mechanism on this host: %s", mech.Reason)
	}
	for _, mode := range modes {
		t.Run(string(mode), func(t *testing.T) {
			dir := t.TempDir()
			ws, home, bind := filepath.Join(dir, "ws"), filepath.Join(dir, "home"), filepath.Join(dir, "bus")
			for _, d := range []string{ws, home, bind} {
				if err := os.MkdirAll(d, 0o700); err != nil {
					t.Fatal(err)
				}
			}
			view := View{Workspace: ws, Home: home, ReadOnly: []string{filepath.Dir(exe)}, Binds: []string{bind}}
			exe2, args2, err := WrapExec(Mechanism{Name: mode}, view, exe, exe, []string{"-test.run=^TestWrapExecRunsUnprivileged$"})
			if err != nil {
				t.Fatalf("WrapExec: %v", err)
			}
			cmd := exec.Command(exe2, args2...)
			cmd.Env = []string{"TRELLIS_WRAPEXEC_CHILD=1", "TRELLIS_WS=" + ws, "TRELLIS_BIND=" + bind}
			out, err := cmd.CombinedOutput()
			if err != nil || !strings.Contains(string(out), "CHILD-OK") {
				t.Fatalf("sandboxed child: %v\n%s", err, out)
			}
			for _, f := range []string{filepath.Join(ws, "ok.txt"), filepath.Join(bind, "bind.txt")} {
				if _, err := os.Stat(f); err != nil {
					t.Fatalf("child file missing: %v", err)
				}
			}
		})
	}
}

func TestWrapWithSeccompFDGolden(t *testing.T) {
	origSys := listSystemROPaths
	origBwrap := resolveBwrapExe
	listSystemROPaths = func() []string { return []string{"/usr", "/lib"} }
	resolveBwrapExe = func() string { return "/usr/bin/bwrap" }
	t.Cleanup(func() {
		listSystemROPaths = origSys
		resolveBwrapExe = origBwrap
	})

	view := View{Workspace: "/srv/trellis/ws/coder", Home: "/var/lib/trellis/agents/coder"}
	mech, exe2, args2, err := WrapWithSeccompFD(Mechanism{Name: ModeBwrap}, view, 5, "", "/opt/chs/chrome", []string{"--headless"})
	if err != nil {
		t.Fatalf("WrapWithSeccompFD(bwrap): %v", err)
	}
	if mech.Name != ModeBwrap || exe2 != "/usr/bin/bwrap" {
		t.Fatalf("got (%v, %q)", mech, exe2)
	}
	joined := strings.Join(args2, " ")
	if !strings.Contains(joined, "--seccomp 5 -- /opt/chs/chrome --headless") {
		t.Fatalf("args2 missing --seccomp 5: %q", args2)
	}

	mechL, exeL, argsL, err := WrapWithSeccompFD(Mechanism{Name: ModeLandlock}, view, 5, "/opt/bin/trellisd", "/opt/chs/chrome", []string{"--headless"})
	if err != nil {
		t.Fatalf("WrapWithSeccompFD(landlock): %v", err)
	}
	if mechL.Name != ModeLandlock || exeL != "/opt/bin/trellisd" || argsL[0] != "sandbox-exec" || argsL[len(argsL)-1] != "--headless" {
		t.Fatalf("landlock = (%v, %q, %q)", mechL, exeL, argsL)
	}
}

func TestBwrapSeccompFD5WithPipes(t *testing.T) {
	if os.Getenv("TRELLIS_BWRAP_FD5_CHILD") == "1" {
		if err := unix.Unshare(unix.CLONE_NEWUSER); !errors.Is(err, unix.EPERM) {
			t.Fatalf("unshare(CLONE_NEWUSER) = %v, want EPERM", err)
		}
		in := os.NewFile(3, "fd3")
		out := os.NewFile(4, "fd4")
		buf := make([]byte, 256)
		n, err := in.Read(buf)
		if err != nil {
			t.Fatalf("read fd3: %v", err)
		}
		if _, err := out.Write(buf[:n]); err != nil {
			t.Fatalf("write fd4: %v", err)
		}
		return
	}
	mech := Probe()
	if !mech.BwrapOK {
		t.Skipf("bwrap unavailable: %s", mech.Reason)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	ws, home := filepath.Join(dir, "ws"), filepath.Join(dir, "home")
	for _, d := range []string{ws, home} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	view := View{Workspace: ws, Home: home, ReadOnly: []string{filepath.Dir(exe)}}
	_, exe2, args2, err := WrapWithSeccompFD(Mechanism{Name: ModeBwrap}, view, 5, "", exe, []string{"-test.run=^TestBwrapSeccompFD5WithPipes$"})
	if err != nil {
		t.Fatalf("WrapWithSeccompFD: %v", err)
	}
	inR, inW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	outR, outW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	seccompPipe, err := SeccompFilterPipe()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(exe2, args2...)
	cmd.Env = []string{"TRELLIS_BWRAP_FD5_CHILD=1"}
	cmd.ExtraFiles = []*os.File{inR, outW, seccompPipe}
	if err := cmd.Start(); err != nil {
		t.Fatalf("start: %v", err)
	}
	_ = inR.Close()
	_ = outW.Close()
	_ = seccompPipe.Close()
	defer func() { _ = inW.Close(); _ = outR.Close() }()

	msg := []byte(`{"id":1,"method":"Browser.getVersion"}` + "\x00")
	if _, err := inW.Write(msg); err != nil {
		t.Fatalf("write pipe: %v", err)
	}
	got := make([]byte, len(msg))
	if _, err := outR.Read(got); err != nil {
		t.Fatalf("read pipe: %v", err)
	}
	if string(got) != string(msg) {
		t.Fatalf("got %q, want %q", got, msg)
	}
	if err := cmd.Wait(); err != nil {
		t.Fatalf("wait: %v", err)
	}
}
