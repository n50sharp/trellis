//go:build e2e && privileged && windows

// Windows privileged helpers for core/e2e/e2e005 (spec 005 acceptance suite, scenarios 1 to 8).
// Spec: specs/005-m1-agent-works-unattended/spec.md ("Acceptance scenarios" 1-8).
package e2e005_test

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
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
	e5PipeSeq            atomic.Uint64
)

func requirePrivileged(t *testing.T) {
	t.Helper()
	tok := windows.GetCurrentProcessToken()
	if !tok.IsElevated() {
		t.Fatalf("privileged e2e005 suite requires elevated Administrator or LocalSystem")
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
	t.Fatalf("privileged e2e005 suite requires Administrator or LocalSystem membership")
}

func exeSuffix() string { return ".exe" }

func endpointFlag() string { return "--pipe" }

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
	setProtectedPathSDDL(t, dir, "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FRFX;;;AU)")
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
	return fmt.Sprintf(`\\.\pipe\trellis-test-e5-%s-%d-%d`, name, os.Getpid(), e5PipeSeq.Add(1))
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

func giveToAgent(t *testing.T, p string, ag accounts.Agent) {
	t.Helper()
	_ = exec.Command("icacls", p, "/grant", fmt.Sprintf("%s:(OI)(CI)F", ag.OSUser), "/T", "/Q").Run()
}

func prepareAuxBundlePermissions(t *testing.T, rootDir string) {
	t.Helper()
	// Release root must be readable/executable by LocalSystem, Administrators, and Authenticated Users (agents).
	setProtectedPathSDDL(t, rootDir, "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FRFX;;;AU)")
	_ = exec.Command("icacls", filepath.Join(rootDir, "*"), "/reset", "/T", "/Q").Run()
}

func agentUserRange(t *testing.T, ag accounts.Agent, slot int) fence.UserRange {
	t.Helper()
	sid, _, _, err := windows.LookupSID("", ag.OSUser)
	if err != nil {
		t.Fatalf("LookupSID(%s): %v", ag.OSUser, err)
	}
	return fence.UserRange{
		Name: ag.Name,
		SID:  sid.String(),
		Slot: slot,
	}
}

func userExists(name string) bool {
	_, _, _, err := windows.LookupSID("", name)
	return err == nil
}

func prepareCoreRunDir(*testing.T, *[]string) {}

func osLeftovers(agent, _ string, _ []string, _ int) []string {
	pipe := `\\.\pipe\trellis-core-agent-` + agent
	f, err := os.OpenFile(pipe, os.O_RDWR, 0)
	if err == nil {
		_ = f.Close()
		return []string{"agent pipe " + pipe}
	}
	if errors.Is(err, windows.ERROR_PIPE_BUSY) || errors.Is(err, os.ErrPermission) {
		return []string{fmt.Sprintf("agent pipe %s still exists (%v)", pipe, err)}
	}
	return nil
}

// execRawSuccessCmd returns an absolute .exe argv slice for exec.raw that exits 0 on Windows.
func execRawSuccessCmd() []string {
	sysRoot := os.Getenv("SystemRoot")
	if sysRoot == "" {
		sysRoot = `C:\Windows`
	}
	return []string{filepath.Join(sysRoot, "System32", "whoami.exe")}
}

// expectedHelperOSUser returns the OS user name expected in grant_used on Windows LocalSystem/Admin.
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

type managedProc struct {
	cmd    *exec.Cmd
	job    windows.Handle
	stdout *syncBuf
	stderr *syncBuf
	done   chan error
	once   sync.Once
}

func startManagedProc(t *testing.T, exe string, args []string) *managedProc {
	t.Helper()
	return startManagedCommand(t, exec.Command(exe, args...))
}

func startManagedCommand(t *testing.T, cmd *exec.Cmd) *managedProc {
	t.Helper()
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		t.Fatalf("CreateJobObject: %v", err)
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
		t.Fatalf("SetInformationJobObject: %v", err)
	}

	stdout := &syncBuf{}
	stderr := &syncBuf{}
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	cmd.SysProcAttr = &windows.SysProcAttr{CreationFlags: windows.CREATE_NEW_PROCESS_GROUP}
	if err := cmd.Start(); err != nil {
		_ = windows.CloseHandle(job)
		t.Fatalf("start %s: %v", cmd.Path, err)
	}
	if h, openErr := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(cmd.Process.Pid)); openErr == nil {
		_ = windows.AssignProcessToJobObject(job, h)
		_ = windows.CloseHandle(h)
	}
	done := make(chan error, 1)
	go func() {
		done <- cmd.Wait()
	}()
	p := &managedProc{cmd: cmd, job: job, stdout: stdout, stderr: stderr, done: done}
	t.Cleanup(func() { p.stop() })
	return p
}

func (p *managedProc) stop() {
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
		case <-time.After(4 * time.Second):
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
