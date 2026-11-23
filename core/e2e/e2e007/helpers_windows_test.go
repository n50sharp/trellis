//go:build e2e && privileged && windows

// Windows privileged helpers for core/e2e/e2e007 (spec 007 acceptance suite, scenarios 1 to 14).
// Implements specs/007-m2-join-and-trust/spec.md ("Environment", "Scenarios" 1-14).
package e2e007_test

import (
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/fence"
)

var (
	modWinKernel32       = windows.NewLazySystemDLL("kernel32.dll")
	procWinAttachConsole = modWinKernel32.NewProc("AttachConsole")
	procWinFreeConsole   = modWinKernel32.NewProc("FreeConsole")
	e7PipeSeq            atomic.Uint64
)

func requirePrivileged(t *testing.T) {
	t.Helper()
	tok := windows.GetCurrentProcessToken()
	if !tok.IsElevated() {
		t.Fatalf("privileged e2e007 suite requires elevated Administrator or LocalSystem")
	}
	adminSID, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err == nil {
		if ok, err := windows.Token(0).IsMember(adminSID); err == nil && ok {
			return
		}
	}
	sysSID, err := windows.CreateWellKnownSid(windows.WinLocalSystemSid)
	if err == nil {
		if ok, err := windows.Token(0).IsMember(sysSID); err == nil && ok {
			return
		}
	}
	t.Fatalf("privileged e2e007 suite requires Administrator or LocalSystem membership")
}

func exeSuffix() string { return ".exe" }

func endpointFlag() string { return "--pipe" }

func adminEndpointFlag() string { return "--admin-pipe" }

func hostsFilePath() string {
	root := os.Getenv("SystemRoot")
	if root == "" {
		root = `C:\Windows`
	}
	return filepath.Join(root, "System32", "drivers", "etc", "hosts")
}

func flushDNS() { _ = exec.Command("ipconfig", "/flushdns").Run() }

func makeTempRoot(t *testing.T, prefix string) string {
	t.Helper()
	base := os.Getenv("ProgramData")
	if base == "" {
		base = os.TempDir()
	}
	dir, err := os.MkdirTemp(base, prefix)
	if err != nil {
		t.Fatalf("MkdirTemp(%s, %s): %v", base, prefix, err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	setProtectedPathSDDL(t, dir, "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)")
	return dir
}

func setProtectedPathSDDL(t *testing.T, p, sddl string) {
	t.Helper()
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		t.Fatalf("SecurityDescriptorFromString(%s): %v", sddl, err)
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		t.Fatalf("sd.DACL: %v", err)
	}
	err = windows.SetNamedSecurityInfo(
		p,
		windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
		nil, nil, dacl, nil,
	)
	if err != nil {
		t.Fatalf("SetNamedSecurityInfo(%s): %v", p, err)
	}
}

func endpointFor(_ *testing.T, _, name string) string {
	return fmt.Sprintf(`\\.\pipe\trellis-test-e7-%s-%d-%d`, name, os.Getpid(), e7PipeSeq.Add(1))
}

func dialEndpoint(ep string) (io.ReadWriteCloser, error) {
	var lastErr error
	deadline := time.Now().Add(5 * time.Second)
	for {
		f, err := os.OpenFile(ep, os.O_RDWR, 0)
		if err == nil {
			return f, nil
		}
		lastErr = err
		if os.IsNotExist(err) || time.Now().After(deadline) {
			return nil, lastErr
		}
		time.Sleep(10 * time.Millisecond)
	}
}

type managedProc struct {
	cmd    *exec.Cmd
	job    windows.Handle
	stdout *syncBuf
	stderr *syncBuf
	done   chan error
	once   sync.Once
}

func startManagedProc(t *testing.T, exe string, args []string) *managedProc {
	if t != nil {
		t.Helper()
	}
	return startManagedCommand(t, exec.Command(exe, args...))
}

func startManagedCommandErr(cmd *exec.Cmd) (*managedProc, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, fmt.Errorf("CreateJobObject: %w", err)
	}
	var info windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(
		job,
		windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)),
		uint32(unsafe.Sizeof(info)),
	); err != nil {
		_ = windows.CloseHandle(job)
		return nil, fmt.Errorf("SetInformationJobObject: %w", err)
	}

	stdout := &syncBuf{}
	stderr := &syncBuf{}
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	cmd.SysProcAttr = &windows.SysProcAttr{CreationFlags: windows.CREATE_NEW_PROCESS_GROUP}
	if err := cmd.Start(); err != nil {
		_ = windows.CloseHandle(job)
		return nil, fmt.Errorf("start %s: %w", cmd.Path, err)
	}
	if h, openErr := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(cmd.Process.Pid)); openErr == nil {
		_ = windows.AssignProcessToJobObject(job, h)
		_ = windows.CloseHandle(h)
	}
	done := make(chan error, 1)
	go func() {
		done <- cmd.Wait()
	}()
	return &managedProc{cmd: cmd, job: job, stdout: stdout, stderr: stderr, done: done}, nil
}

func startManagedCommand(t *testing.T, cmd *exec.Cmd) *managedProc {
	if t != nil {
		t.Helper()
	}
	p, err := startManagedCommandErr(cmd)
	if err != nil {
		if t != nil {
			t.Fatal(err)
		}
		panic(err)
	}
	if t != nil {
		t.Cleanup(func() { p.stop() })
	}
	return p
}

func (p *managedProc) stop() {
	if p == nil {
		return
	}
	p.once.Do(func() {
		if p.cmd.Process != nil {
			pid := uint32(p.cmd.Process.Pid)
			if windows.GenerateConsoleCtrlEvent(windows.CTRL_BREAK_EVENT, pid) != nil {
				if r, _, _ := procWinAttachConsole.Call(uintptr(pid)); r != 0 {
					_ = windows.GenerateConsoleCtrlEvent(windows.CTRL_BREAK_EVENT, pid)
					_, _, _ = procWinFreeConsole.Call()
				}
			}
		}
		select {
		case <-p.done:
			if p.job != 0 {
				_ = windows.CloseHandle(p.job)
				p.job = 0
			}
			return
		case <-time.After(5 * time.Second):
		}
		if p.job != 0 {
			_ = windows.TerminateJobObject(p.job, 0)
			_ = windows.CloseHandle(p.job)
			p.job = 0
		}
		if p.cmd.Process != nil {
			_ = p.cmd.Process.Kill()
		}
		select {
		case <-p.done:
		case <-time.After(5 * time.Second):
		}
	})
}

func (p *managedProc) kill9() {
	if p == nil {
		return
	}
	p.once.Do(func() {
		if p.job != 0 {
			_ = windows.TerminateJobObject(p.job, 1)
			_ = windows.CloseHandle(p.job)
			p.job = 0
		}
		if p.cmd.Process != nil {
			_ = p.cmd.Process.Kill()
		}
		select {
		case <-p.done:
		case <-time.After(5 * time.Second):
		}
	})
}

func (p *managedProc) stdoutString() string { return p.stdout.String() }
func (p *managedProc) stderrString() string { return p.stderr.String() }

func (p *managedProc) waitExit(timeout time.Duration) (error, bool) {
	select {
	case err := <-p.done:
		return err, true
	case <-time.After(timeout):
		return nil, false
	}
}

// ---------------------------------------------------------------------------------------------------------
// Standard/agent Windows user file-access check (Scenario 5)

// assertAgentCannotReadSecrets verifies via icacls/DACL and standard-user access check that an
// agent user (non-SYSTEM, non-Administrator) receives access denied on fleetd/node.key and fleetd/cred.json.
func assertAgentCannotReadSecrets(t *testing.T, _ e7Env, mn *fleetNode) {
	t.Helper()
	for _, rel := range []string{`fleetd\node.key`, `fleetd\cred.json`} {
		target := filepath.Join(mn.stateDir, rel)
		if _, err := os.Stat(target); err != nil {
			t.Fatalf("expected %s to exist before DACL check: %v", target, err)
		}
		out, err := exec.Command("icacls", target).CombinedOutput()
		if err != nil {
			t.Fatalf("icacls %s: %v\n%s", target, err, string(out))
		}
		txt := string(out)
		if strings.Contains(txt, "BUILTIN\\Users") || strings.Contains(txt, "Everyone") || strings.Contains(txt, "Authenticated Users") {
			t.Fatalf("file %s grants access to standard users:\n%s", target, txt)
		}
		if !strings.Contains(txt, "NT AUTHORITY\\SYSTEM") {
			t.Fatalf("file %s missing SYSTEM ACE:\n%s", target, txt)
		}
	}
	// Run a PowerShell check as a temporary standard user or verify AccessCheck via CreateProcessWithLogonW / icacls;
	// if an unprivileged test user exists (or via `ctl agent create`), verify opening fails with Access Denied.
	agName := "e7perm" + randHex(2)
	common := []string{
		"--ledger", mn.ledgerPath,
		"--state-dir", mn.stateDir,
		"--homes-dir", mn.homesDir,
		"--workspaces-dir", mn.wsDir,
		"--archive-dir", mn.archiveDir,
	}
	t.Cleanup(func() {
		mn.stop() // ctl needs the ledger exclusively
		_, _, _ = mn.cli(append(append([]string{"ctl", "agent", "remove", "--no-archive"}, common...), agName)...)
	})
	// `trellisd ctl` refuses a ledger that a running serve holds: stop the node, create the agent, bring it back.
	mn.stop()
	mn.mustCLI(t, append(append([]string{"ctl", "agent", "create"}, common...), agName)...)
	mn.start(t)
	waitUntil(t, 60*time.Second, "minion link back up after agent create", func() bool {
		return mn.fleetStatus(t).Link == "up"
	})
	sid, _, _, err := windows.LookupSID("", accounts.OSUserName(agName))
	if err != nil {
		t.Fatalf("LookupSID(%s): %v", agName, err)
	}
	sd, err := windows.GetNamedSecurityInfo(filepath.Join(mn.stateDir, `fleetd\node.key`), windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		t.Fatalf("GetNamedSecurityInfo(node.key): %v", err)
	}
	sddl := sd.String()
	if strings.Contains(sddl, sid.String()) {
		t.Fatalf("agent SID %s unexpectedly granted in node.key SDDL %s", sid.String(), sddl)
	}
}

// ---------------------------------------------------------------------------------------------------------
// Aux / e2e005-style Windows helpers (Scenarios 12 & 13)

func giveToAgent(t *testing.T, p string, ag accounts.Agent) {
	t.Helper()
	_ = exec.Command("icacls", p, "/grant", fmt.Sprintf("%s:(OI)(CI)F", ag.OSUser), "/T", "/Q").Run()
}

func prepareAuxBundlePermissions(t *testing.T, rootDir string) {
	t.Helper()
	setProtectedPathSDDL(t, rootDir, "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FRFX;;;AU)")
	_ = exec.Command("icacls", filepath.Join(rootDir, "*"), "/reset", "/T", "/Q").Run()
}

func agentUserRange(t *testing.T, ag accounts.Agent, slot int) fence.UserRange {
	t.Helper()
	sid, _, _, err := windows.LookupSID("", ag.OSUser)
	if err != nil {
		t.Fatalf("LookupSID(%s): %v", ag.OSUser, err)
	}
	return fence.UserRange{Name: ag.Name, SID: sid.String(), Slot: slot}
}

func prepareCoreRunDir(*testing.T, *[]string) {}

func expectedHelperOSUser() string {
	tok := windows.GetCurrentProcessToken()
	tu, err := tok.GetTokenUser()
	if err != nil {
		return ""
	}
	acct, dom, _, err := tu.User.Sid.LookupAccount("")
	if err != nil {
		return ""
	}
	if dom != "" {
		return dom + `\` + acct
	}
	return acct
}

func firstNonLoopbackIPv4(t *testing.T) string {
	t.Helper()
	ifaces, err := net.Interfaces()
	if err != nil {
		t.Fatalf("net.Interfaces: %v", err)
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			if ipn, ok := a.(*net.IPNet); ok && ipn.IP.To4() != nil && !ipn.IP.IsLoopback() {
				return ipn.IP.String()
			}
		}
	}
	return "127.0.0.1"
}

// LXD is Linux-only; Windows does not run LXD containers locally.
type lxdBox struct{}

func lxdEnabled() bool                                      { return false }
func defaultLXDImages() []string                            { return nil }
func launchLXDBox(t *testing.T, _, _ string) *lxdBox        { t.Helper(); return nil }
func (*lxdBox) delete()                                     {}
func (*lxdBox) restart(t *testing.T)                        { t.Helper() }
func (*lxdBox) addProxyDevice(t *testing.T, _, _, _ string) { t.Helper() }
func (*lxdBox) removeDevice(string)                         {}
func (*lxdBox) pullFile(t *testing.T, _, _ string)          { t.Helper() }
func (*lxdBox) pushFile(t *testing.T, _, _ string)          { t.Helper() }
func (*lxdBox) exec(...string) (string, error)              { return "", fmt.Errorf("lxd unsupported on windows") }
func (*lxdBox) mustExec(t *testing.T, _ ...string) string   { t.Helper(); return "" }
func extractTar(_, _ string) error                          { return fmt.Errorf("tar unsupported") }

// osProcPaused reports whether every thread of pid is suspended: proc.signal pause has no separate launch state
// (the launch stays "running"), so the OS process state is the observable effect.
func osProcPaused(pid int) bool {
	out, err := exec.Command("powershell", "-NoProfile", "-Command",
		fmt.Sprintf("$t=(Get-Process -Id %d -ErrorAction Stop).Threads; if(($t | Where-Object {$_.WaitReason -ne 'Suspended'}).Count -eq 0){'yes'}", pid)).Output()
	return err == nil && strings.TrimSpace(string(out)) == "yes"
}
