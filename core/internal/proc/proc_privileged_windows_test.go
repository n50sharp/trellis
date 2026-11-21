//go:build privileged && windows

// Privileged Windows test for package proc, run AS LocalSystem: real agent accounts,
// the per-agent named pipe, the agent bus pipe, pause/resume/kill.
package proc

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/supervisor"
)

func isLocalSystem(t *testing.T) bool {
	t.Helper()
	tu, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	return tu.User.Sid.String() == "S-1-5-18"
}

func setDirSDDL(t *testing.T, dir, sddl string) {
	t.Helper()
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		t.Fatalf("SDDL %q: %v", sddl, err)
	}
	dacl, _, err := sd.DACL()
	if err != nil || dacl == nil {
		t.Fatalf("DACL: %v", err)
	}
	err = windows.SetNamedSecurityInfo(dir, windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, dacl, nil)
	runtime.KeepAlive(sd)
	if err != nil {
		t.Fatalf("SetNamedSecurityInfo(%s): %v", dir, err)
	}
}

func copyFile(t *testing.T, src, dst string) {
	t.Helper()
	in, err := os.Open(src)
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	out, err := os.Create(dst)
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

func dialPipe(path string) (io.ReadWriteCloser, error) {
	return os.OpenFile(path, os.O_RDWR, 0)
}

// listenBusPipe plays aux: \\.\pipe\trellis-bus-<agent> for the agent SID and SYSTEM.
func listenBusPipe(t *testing.T, path, sid string) <-chan string {
	t.Helper()
	ln, err := api.ListenWithSID(path, sid)
	if err != nil {
		t.Fatalf("bus pipe %s: %v", path, err)
	}
	t.Cleanup(func() { _ = ln.Close() })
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
					lines <- strings.TrimRight(line, "\r\n")
				}
			}()
		}
	}()
	return lines
}

func TestPrivilegedAgentLaunchWindows(t *testing.T) {
	if !isLocalSystem(t) {
		t.Fatal("privileged Windows proc test must run as LocalSystem (CreateProcessAsUser, no seclogon)")
	}
	nodeSrc, err := exec.LookPath("node")
	if err != nil {
		t.Fatalf("node not found: %v", err)
	}
	var rnd [3]byte
	if _, err := rand.Read(rnd[:]); err != nil {
		t.Fatal(err)
	}
	suffix := hex.EncodeToString(rnd[:])[:5]
	base := os.Getenv("ProgramData")
	if base == "" {
		base = `C:\ProgramData`
	}
	root := filepath.Join(base, "trellis-test-proc-"+suffix)
	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(root) })
	setDirSDDL(t, root, "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)")

	w, err := ledger.Open(filepath.Join(root, "ledger.db"), "n-priv-proc-win")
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
	// "trellis-a-" + name must stay within the 20-character SAM account name.
	p1, p2 := "tpa-"+suffix, "tpb-"+suffix
	ctx := t.Context()
	var a1 accounts.Agent
	var sids []string
	for _, n := range []string{p1, p2} {
		_, _ = mgr.Remove(ctx, n, false)
		ag, err := mgr.Create(ctx, n)
		if err != nil {
			t.Fatalf("create %s: %v", n, err)
		}
		name := n
		t.Cleanup(func() { _, _ = mgr.Remove(t.Context(), name, false) })
		sid, err := accountSID(ag.OSUser)
		if err != nil {
			t.Fatal(err)
		}
		sids = append(sids, sid)
		if n == p1 {
			a1 = ag
		}
	}

	// Runtime and aux slot: read and execute for both agents only.
	binDir := filepath.Join(root, "bin")
	auxRoot := filepath.Join(root, "releases", "aux", "a")
	for _, d := range []string{binDir, auxRoot} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	sddl := "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"
	for _, sid := range sids {
		sddl += fmt.Sprintf("(A;OICI;FRFX;;;%s)", sid)
	}
	nodeExe := filepath.Join(binDir, "node.exe")
	copyFile(t, nodeSrc, nodeExe)
	script := writeAgentScript(t, auxRoot)
	setDirSDDL(t, binDir, sddl)
	setDirSDDL(t, filepath.Join(root, "releases"), sddl)

	var out syncBuf
	srv := &api.Server{Ledger: w, Logf: func(string, ...any) {}}
	svc := &Service{
		Launcher: supervisor.NewLauncher(supervisor.WithLedger(w)),
		Accounts: mgr,
		Ledger:   w,
		Serve:    srv.ServeWith,
		NodeExe:  nodeExe,
		AuxRoot:  func() string { return auxRoot },
		Stdout:   &out,
		Stderr:   &out,
		Ctx:      t.Context(),
	}
	t.Cleanup(func() {
		poll(3*time.Second, func() bool { return !svc.EndpointOpen(p1) && !svc.EndpointOpen(p2) })
	})
	lines := listenBusPipe(t, expectedBus("", p1), sids[0])
	defer func() {
		if t.Failed() {
			t.Logf("agent output:\n%s", out.String())
		}
	}()
	runAgentScenario(t, &agentScenario{
		svc: svc, agent: p1, other: p2, workspace: a1.Workspace,
		nodeExe: nodeExe, script: script, busLines: lines, dial: dialPipe,
	})
}

// TestPrivilegedJobMembershipWindows checks the real IsProcessInJob path of section 2.1
// against a supervisor launch: the launch and its child pass, the core and an unrelated
// process do not, and an unrelated process that is put into the launch's Job Object
// passes although it is no descendant (membership, not ancestry). After the launch is
// killed nothing passes.
func TestPrivilegedJobMembershipWindows(t *testing.T) {
	if !isLocalSystem(t) {
		t.Fatal("privileged Windows proc test must run as LocalSystem")
	}
	nodeExe, err := exec.LookPath("node")
	if err != nil {
		t.Fatalf("node not found: %v", err)
	}
	dir := t.TempDir()
	script := filepath.Join(dir, "job.js")
	const js = `const {spawn} = require('child_process');
const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {stdio: 'ignore'});
console.log('child ' + c.pid);
setTimeout(() => {}, 60000);
`
	if err := os.WriteFile(script, []byte(js), 0o600); err != nil {
		t.Fatal(err)
	}
	const principal = "agent:trellis-test-job"
	var out syncBuf
	l := supervisor.NewLauncher()
	launch, err := l.Launch(t.Context(), supervisor.Spec{
		Principal: principal, Kind: supervisor.KindAgent, Exe: nodeExe, Args: []string{script},
		Dir: dir, Stdout: &out, Stderr: &out,
	})
	if err != nil {
		t.Fatalf("launch: %v", err)
	}
	killed := false
	kill := func() {
		if !killed {
			killed = true
			_ = l.Signal(launch.ID, supervisor.SignalKill)
		}
	}
	t.Cleanup(kill)

	var childPID int
	if !poll(15*time.Second, func() bool {
		for _, line := range strings.Split(out.String(), "\n") {
			if _, err := fmt.Sscanf(strings.TrimSpace(line), "child %d", &childPID); err == nil && childPID > 0 {
				return true
			}
		}
		return false
	}) {
		t.Fatalf("launch never reported its child; output:\n%s", out.String())
	}

	svc := &Service{Launcher: l}
	for _, tc := range []struct {
		name      string
		pid       int
		principal string
		want      bool
	}{
		{"launch", launch.PID, principal, true},
		{"child", childPID, principal, true},
		{"launch as another agent", launch.PID, "agent:trellis-test-nobody", false},
		{"core itself", os.Getpid(), principal, false},
	} {
		if got := svc.pidInLaunchJob(tc.pid, tc.principal); got != tc.want {
			t.Errorf("%s (pid %d, %s): %v, want %v", tc.name, tc.pid, tc.principal, got, tc.want)
		}
	}

	stranger := exec.Command(nodeExe, "-e", "setTimeout(() => {}, 60000)")
	if err := stranger.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = stranger.Process.Kill(); _ = stranger.Wait() })
	if svc.pidInLaunchJob(stranger.Process.Pid, principal) {
		t.Fatal("process outside the launch's Job Object passed")
	}

	root, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(launch.PID))
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(root)
	const jobAssign = 0x0001 // JOB_OBJECT_ASSIGN_PROCESS
	jobs, err := launchJobsAccess(root, jobAssign)
	if err != nil {
		t.Fatal(err)
	}
	defer closeHandles(jobs)
	if len(jobs) != 1 {
		t.Fatalf("found %d Job Objects holding the launch, want 1", len(jobs))
	}
	sp, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(stranger.Process.Pid))
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(sp)
	if err := windows.AssignProcessToJobObject(jobs[0], sp); err != nil {
		t.Fatalf("AssignProcessToJobObject: %v", err)
	}
	if !svc.pidInLaunchJob(stranger.Process.Pid, principal) {
		t.Fatal("process inside the launch's Job Object (not a descendant) was refused")
	}

	kill()
	if !poll(10*time.Second, func() bool { _, ok := l.Lookup(launch.PID); return !ok }) {
		t.Fatal("launch still running after kill")
	}
	for _, pid := range []int{launch.PID, childPID, stranger.Process.Pid} {
		if svc.pidInLaunchJob(pid, principal) {
			t.Errorf("pid %d passed after the launch exited", pid)
		}
	}
}
