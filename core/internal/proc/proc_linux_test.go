//go:build linux

package proc

import (
	"bufio"
	"bytes"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/sandbox"
	"trellis.dev/core/internal/supervisor"
)

// TestMain lets the test binary stand in for trellisd: `<test> sandbox-exec ...` runs
// the sandbox helper exactly as cmd/trellisd does (the Landlock re-exec and the bwrap
// seccomp trampoline built by sandbox.WrapExec).
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == "sandbox-exec" {
		if err := sandbox.ExecLandlock(os.Args[2:]); err != nil {
			fmt.Fprintf(os.Stderr, "sandbox-exec: %v\n", err)
		}
		os.Exit(1)
	}
	os.Exit(m.Run())
}

func TestParseStat(t *testing.T) {
	raw := []byte("1234 (node (weird) name) S 99 1234 1234 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 7 0 555666 0 0")
	pi, err := parseStat(raw)
	if err != nil || pi.PPID != 99 || pi.Start != 555666 {
		t.Fatalf("parseStat = %+v, %v", pi, err)
	}
	if _, err := parseStat([]byte("1 (x) Z 0 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 5 0 0")); err == nil {
		t.Fatal("zombie accepted")
	}
	if _, err := parseStat([]byte("garbage")); err == nil {
		t.Fatal("garbage accepted")
	}
}

// TestAncestryRealProcesses runs a real launch whose shell starts a grandchild and checks
// the /proc walk: the launch, its child and grandchild resolve; this test process (same
// uid, not a launch) does not.
func TestAncestryRealProcesses(t *testing.T) {
	me, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	l := supervisor.NewLauncher()
	pidFile := filepath.Join(t.TempDir(), "pids")
	launch, err := l.Launch(t.Context(), supervisor.Spec{
		Principal: "agent:coder", Kind: supervisor.KindAgent, OSUser: me.Username, Exe: "/bin/sh",
		Args: []string{"-c", `sh -c 'echo $$ > "$0"; exec sleep 5' "$0" & wait`, pidFile},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Signal(launch.ID, supervisor.SignalKill) })
	var grandchild int
	if !poll(2*time.Second, func() bool {
		raw, err := os.ReadFile(pidFile)
		if err != nil {
			return false
		}
		grandchild, err = strconv.Atoi(string(bytes.TrimSpace(raw)))
		return err == nil && grandchild > 0
	}) {
		t.Fatal("grandchild pid not written")
	}
	svc := &Service{Launcher: l}
	if !svc.pidIsLaunchOf(launch.PID, "agent:coder") {
		t.Fatal("launch pid not recognised")
	}
	if !svc.pidIsLaunchOf(grandchild, "agent:coder") {
		t.Fatal("descendant of the launch not recognised")
	}
	if svc.pidIsLaunchOf(grandchild, "agent:other") {
		t.Fatal("descendant resolved for another agent")
	}
	if svc.pidIsLaunchOf(os.Getpid(), "agent:coder") {
		t.Fatal("the test process (not a launch) was recognised")
	}
	_ = l.Signal(launch.ID, supervisor.SignalKill)
	if !poll(2*time.Second, func() bool { return !svc.pidIsLaunchOf(launch.PID, "agent:coder") }) {
		t.Fatal("exited launch still recognised")
	}
}

func dialUnix(path string) (io.ReadWriteCloser, error) {
	c, err := net.DialTimeout("unix", path, time.Second)
	if err != nil {
		return nil, err
	}
	_ = c.SetDeadline(time.Now().Add(3 * time.Second))
	return c, nil
}

// listenBus plays aux: it creates the agent bus socket (0666) and reports each line.
func listenBus(t *testing.T, path string) <-chan string {
	t.Helper()
	_ = os.Remove(path)
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatalf("bus listen %s: %v", path, err)
	}
	if err := os.Chmod(path, 0o666); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close(); _ = os.Remove(path) })
	lines := make(chan string, 4)
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				line, err := bufio.NewReader(c).ReadString('\n')
				if err == nil {
					lines <- line[:len(line)-1]
				}
			}()
		}
	}()
	return lines
}

// TestAgentLaunchUnprivileged runs the whole path as the current user: real supervisor,
// real per-agent socket served by api.Server.ServeWith, the real sandbox (bwrap through
// the seccomp trampoline, and Landlock) and a real node agent.
func TestAgentLaunchUnprivileged(t *testing.T) {
	nodeExe, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not on PATH")
	}
	mech := sandbox.Probe()
	var modes []sandbox.Mode
	if mech.BwrapOK {
		modes = append(modes, sandbox.ModeBwrap)
	}
	if mech.LandlockABI >= 1 {
		modes = append(modes, sandbox.ModeLandlock)
	}
	if len(modes) == 0 {
		t.Skipf("no sandbox on this host: %s", mech.Reason)
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	me, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	uid, _ := strconv.Atoi(me.Uid)
	gid, _ := strconv.Atoi(me.Gid)

	for _, mode := range modes {
		t.Run(string(mode), func(t *testing.T) {
			root, err := os.MkdirTemp("", "trellis-test-proc-")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.RemoveAll(root) })
			auxRoot := filepath.Join(root, "aux", "a")
			busDir := filepath.Join(root, "bus")
			mk := func(name string) accounts.Agent {
				ag := accounts.Agent{Name: name, OSUser: me.Username, UID: uid, GID: gid,
					Home: filepath.Join(root, "home", name), Workspace: filepath.Join(root, "ws", name)}
				for _, d := range []string{ag.Home, ag.Workspace} {
					if err := os.MkdirAll(d, 0o700); err != nil {
						t.Fatal(err)
					}
				}
				return ag
			}
			for _, d := range []string{auxRoot, busDir} {
				if err := os.MkdirAll(d, 0o755); err != nil {
					t.Fatal(err)
				}
			}
			coder, other := mk("coder"), mk("other")
			script := writeAgentScript(t, auxRoot)
			var out syncBuf
			srv := &api.Server{Ledger: openLedger(t), Logf: func(string, ...any) {}}
			svc := &Service{
				Launcher: supervisor.NewLauncher(),
				Accounts: &fakeAccounts{agents: []accounts.Agent{coder, other}},
				Ledger:   srv.Ledger,
				Serve:    srv.ServeWith,
				NodeExe:  nodeExe,
				AuxRoot:  func() string { return auxRoot },
				Sandbox:  sandbox.Mechanism{Name: mode},
				SelfExe:  self,
				CoreDir:  filepath.Join(root, "core"),
				BusDir:   busDir,
				Stdout:   &out,
				Stderr:   &out,
				Ctx:      t.Context(),
			}
			lines := listenBus(t, expectedBus(busDir, "coder"))
			defer func() {
				if t.Failed() {
					t.Logf("agent output:\n%s", out.String())
				}
			}()
			runAgentScenario(t, &agentScenario{
				svc: svc, agent: "coder", other: "other", workspace: coder.Workspace,
				nodeExe: nodeExe, script: script, busLines: lines, dial: dialUnix,
			})
			fi, err := os.Stat(svc.CoreDir)
			if err != nil || fi.Mode().Perm() != 0o755 {
				t.Fatalf("core dir mode = %v, %v; want 0755", fi.Mode(), err)
			}
		})
	}
}
