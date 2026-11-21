//go:build privileged && windows

// Privileged Windows test for package proc, run AS LocalSystem: real agent accounts,
// the per-agent named pipe, the core-brokered agent bus (bus.attach / bus.connect),
// pause/resume/kill, and Job Object membership of a real agent-user launch.
package proc

import (
	"context"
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

// winAgents is a throwaway agent environment under %ProgramData%: real agent users
// (trellis-a-tp?-<suffix>), a ledger, the node runtime copied into a directory the agents
// may read and execute, and an aux slot with the agent script.
type winAgents struct {
	root, auxRoot, nodeExe, script string
	ledger                         *ledger.Writer
	mgr                            *accounts.Manager
	agents                         []accounts.Agent
	sids                           []string
}

func newWinAgents(t *testing.T, prefixes ...string) *winAgents {
	t.Helper()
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
	e := &winAgents{root: filepath.Join(base, "trellis-test-proc-"+suffix)}
	if err := os.MkdirAll(e.root, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(e.root) })
	setDirSDDL(t, e.root, "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)")

	w, err := ledger.Open(filepath.Join(e.root, "ledger.db"), "n-priv-proc-win")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	e.ledger = w
	e.mgr, err = accounts.NewManager(accounts.Config{
		HomesDir:      filepath.Join(e.root, "homes"),
		WorkspacesDir: filepath.Join(e.root, "ws"),
		ArchiveDir:    filepath.Join(e.root, "archive"),
		StateDir:      filepath.Join(e.root, "state"),
		Ledger:        w,
		Principal:     "admin",
	})
	if err != nil {
		t.Fatal(err)
	}
	// "trellis-a-" + name must stay within the 20-character SAM account name.
	ctx := t.Context()
	for _, pre := range prefixes {
		n := pre + "-" + suffix
		_, _ = e.mgr.Remove(ctx, n, false)
		ag, err := e.mgr.Create(ctx, n)
		if err != nil {
			t.Fatalf("create %s: %v", n, err)
		}
		t.Cleanup(func() { _, _ = e.mgr.Remove(context.Background(), n, false) }) // t.Context() is already cancelled in Cleanup
		sid, err := accountSID(ag.OSUser)
		if err != nil {
			t.Fatal(err)
		}
		e.agents = append(e.agents, ag)
		e.sids = append(e.sids, sid)
	}

	// Runtime and aux slot: read and execute for the agents only.
	binDir := filepath.Join(e.root, "bin")
	e.auxRoot = filepath.Join(e.root, "releases", "aux", "a")
	for _, d := range []string{binDir, e.auxRoot} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	sddl := "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"
	for _, sid := range e.sids {
		sddl += fmt.Sprintf("(A;OICI;FRFX;;;%s)", sid)
	}
	e.nodeExe = filepath.Join(binDir, "node.exe")
	copyFile(t, nodeSrc, e.nodeExe)
	e.script = writeAgentScript(t, e.auxRoot)
	setDirSDDL(t, binDir, sddl)
	setDirSDDL(t, filepath.Join(e.root, "releases"), sddl)
	return e
}

func TestPrivilegedAgentLaunchWindows(t *testing.T) {
	env := newWinAgents(t, "tpa", "tpb")
	p1, p2 := env.agents[0].Name, env.agents[1].Name
	a1, w, mgr, nodeExe, script, auxRoot := env.agents[0], env.ledger, env.mgr, env.nodeExe, env.script, env.auxRoot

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
	defer func() {
		if t.Failed() {
			t.Logf("agent output:\n%s", out.String())
		}
	}()
	runAgentScenario(t, &agentScenario{
		svc: svc, srv: srv, agent: p1, other: p2, workspace: a1.Workspace,
		nodeExe: nodeExe, script: script, dial: dialPipe,
	})
}

// TestPrivilegedJobMembershipWindows checks the real IsProcessInJob path of section 2.1
// against a supervisor launch as a real agent user: the launch and its child pass, the
// core and an unrelated process of the same agent user do not, and a process that is
// put into the launch's Job Object passes although it is no descendant (membership, not
// ancestry). After the launch is killed nothing passes.
func TestPrivilegedJobMembershipWindows(t *testing.T) {
	env := newWinAgents(t, "tpj")
	ag := env.agents[0]
	nodeExe := env.nodeExe
	password, err := env.mgr.Credential(ag.Name)
	if err != nil {
		t.Fatalf("credential: %v", err)
	}
	script := filepath.Join(env.auxRoot, "job.js")
	const js = `const {spawn} = require('child_process');
const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {stdio: 'ignore'});
console.log('child ' + c.pid);
setTimeout(() => {}, 60000);
`
	if err := os.WriteFile(script, []byte(js), 0o600); err != nil {
		t.Fatal(err)
	}
	principal := "agent:" + ag.Name
	var out syncBuf
	l := supervisor.NewLauncher()
	launch, err := l.Launch(t.Context(), supervisor.Spec{
		Principal: principal, Kind: supervisor.KindAgent, OSUser: ag.OSUser, Password: password,
		Exe: nodeExe, Args: []string{script}, Dir: ag.Workspace, Stdout: &out, Stderr: &out,
		// Node aborts at start (ncrypto CSPRNG) without SystemRoot; give it the agent env.
		Env: envList(osEnv(ag)),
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

	// An unrelated process of the same agent user: its own launch (own Job Object) on a
	// launcher the service does not know.
	l2 := supervisor.NewLauncher()
	same, err := l2.Launch(t.Context(), supervisor.Spec{
		Principal: "agent:trellis-test-stranger", Kind: supervisor.KindAgent, OSUser: ag.OSUser, Password: password,
		Exe: nodeExe, Args: []string{"-e", "setTimeout(() => {}, 60000)"}, Dir: ag.Workspace, Stdout: io.Discard, Stderr: io.Discard,
	})
	if err != nil {
		t.Fatalf("same-user launch: %v", err)
	}
	t.Cleanup(func() { _ = l2.Signal(same.ID, supervisor.SignalKill) })
	if svc.pidInLaunchJob(same.PID, principal) {
		t.Fatal("an unrelated process of the same agent user passed")
	}

	// A process outside any launch (started by the core, LocalSystem) fails until it is
	// assigned into the launch's Job Object.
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
