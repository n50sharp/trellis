//go:build privileged && linux

// Privileged Linux test for package proc (run as root in a throwaway container):
// real agent accounts, the real /run/trellis paths, bwrap and Landlock sandboxes.
package proc

import (
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/sandbox"
	"trellis.dev/core/internal/supervisor"
)

func copyExecutable(t *testing.T, src, dst string) {
	t.Helper()
	in, err := os.Open(src)
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(out, in); err != nil {
		t.Fatal(err)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
}

// ensureDir creates dir (0755) and removes it at cleanup only if this test created it.
func ensureDir(t *testing.T, dir string) {
	t.Helper()
	if _, err := os.Stat(dir); err == nil {
		return
	}
	parent := filepath.Dir(dir)
	ensureDir(t, parent)
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Remove(dir) })
}

func TestPrivilegedAgentLaunchLinux(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Fatalf("privileged test requires root (euid 0), got euid %d", os.Geteuid())
	}
	nodeSrc, err := exec.LookPath("node")
	if err != nil {
		t.Fatalf("node not found: %v", err)
	}
	nodeSrc, _ = filepath.EvalSymlinks(nodeSrc)
	selfSrc, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}

	root, err := os.MkdirTemp("", "trellis-test-proc-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(root) })
	if err := os.Chmod(root, 0o755); err != nil {
		t.Fatal(err)
	}
	binDir := filepath.Join(root, "bin")
	auxRoot := filepath.Join(root, "releases", "aux", "a")
	for _, d := range []string{binDir, auxRoot} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	nodeExe := filepath.Join(binDir, "node")
	selfExe := filepath.Join(binDir, "trellisd.test")
	copyExecutable(t, nodeSrc, nodeExe)
	copyExecutable(t, selfSrc, selfExe)
	script := writeAgentScript(t, auxRoot)

	w, err := ledger.Open(filepath.Join(root, "ledger.db"), "n-priv-proc")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	mgr, err := accounts.NewManager(accounts.Config{
		HomesDir:      filepath.Join(root, "homes"),
		WorkspacesDir: filepath.Join(root, "ws"),
		ArchiveDir:    filepath.Join(root, "archive"),
		StateDir:      filepath.Join(root, "state"),
		Ledger:        w,
		Principal:     "admin",
	})
	if err != nil {
		t.Fatal(err)
	}
	const p1, p2 = "trellis-test-p1", "trellis-test-p2"
	ctx := t.Context()
	for _, n := range []string{p1, p2} {
		_, _ = mgr.Remove(ctx, n, false)
	}
	var a1 accounts.Agent
	for _, n := range []string{p1, p2} {
		ag, err := mgr.Create(ctx, n)
		if err != nil {
			t.Fatalf("create %s: %v", n, err)
		}
		if n == p1 {
			a1 = ag
		}
		name := n
		t.Cleanup(func() { _, _ = mgr.Remove(t.Context(), name, false) })
	}

	ensureDir(t, defaultCoreDir)
	ensureDir(t, defaultBusDir)

	var modes []sandbox.Mode
	if sandbox.ProbeMode(sandbox.ModeBwrap).Name == sandbox.ModeBwrap {
		modes = append(modes, sandbox.ModeBwrap)
	}
	if sandbox.ProbeMode(sandbox.ModeLandlock).Name == sandbox.ModeLandlock {
		modes = append(modes, sandbox.ModeLandlock)
	}
	if len(modes) == 0 {
		t.Fatal("neither bwrap nor Landlock is available")
	}
	for _, mode := range modes {
		t.Run(string(mode), func(t *testing.T) {
			_ = os.RemoveAll(filepath.Join(a1.Workspace, "report.json"))
			_ = os.RemoveAll(filepath.Join(a1.Workspace, "beat"))
			var out syncBuf
			srv := &api.Server{Ledger: w, Logf: func(string, ...any) {}}
			svc := &Service{
				Launcher: supervisor.NewLauncher(supervisor.WithLedger(w)),
				Accounts: mgr,
				Ledger:   w,
				Serve:    srv.ServeWith,
				NodeExe:  nodeExe,
				AuxRoot:  func() string { return auxRoot },
				Sandbox:  sandbox.Mechanism{Name: mode},
				SelfExe:  selfExe,
				Stdout:   &out,
				Stderr:   &out,
				Ctx:      t.Context(),
			}
			// Runs after the scenario's kill cleanups: the next mode reuses the socket paths.
			t.Cleanup(func() {
				poll(3*time.Second, func() bool { return !svc.EndpointOpen(p1) && !svc.EndpointOpen(p2) })
			})
			lines := listenBus(t, expectedBus(defaultBusDir, p1))
			defer func() {
				if t.Failed() {
					t.Logf("agent output:\n%s", out.String())
				}
			}()
			runAgentScenario(t, &agentScenario{
				svc: svc, agent: p1, other: p2, workspace: a1.Workspace,
				nodeExe: nodeExe, script: script, busLines: lines, dial: dialUnix, shadowDenied: true,
				checkEndpoint: func(t *testing.T, path string) {
					fi, err := os.Stat(path)
					if err != nil {
						t.Fatal(err)
					}
					st := fi.Sys().(*syscall.Stat_t)
					if int(st.Uid) != a1.UID || fi.Mode().Perm() != 0o600 || fi.Mode()&os.ModeSocket == 0 {
						t.Fatalf("endpoint %s: uid %d mode %v, want uid %d socket 0600", path, st.Uid, fi.Mode(), a1.UID)
					}
					di, err := os.Stat(filepath.Dir(path))
					if err != nil || di.Mode().Perm() != 0o755 {
						t.Fatalf("endpoint dir mode = %v, %v; want 0755", di.Mode(), err)
					}
				},
			})
			if _, err := os.Stat(agentEndpoint(defaultCoreDir, p1)); !os.IsNotExist(err) {
				t.Fatalf("endpoint socket left behind after the last launch: %v", err)
			}
		})
	}
}
