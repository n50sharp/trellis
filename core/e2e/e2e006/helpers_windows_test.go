//go:build e2e && privileged && windows

// Windows privileged helpers for core/e2e/e2e006 (spec 006 acceptance suite, scenarios 1 to 11).
// Implements specs/006-m2-the-fleet/spec.md ("Scenarios" 1-11, "Design decisions" 1-8).
package e2e006_test

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	modWinKernel32       = windows.NewLazySystemDLL("kernel32.dll")
	procWinAttachConsole = modWinKernel32.NewProc("AttachConsole")
	procWinFreeConsole   = modWinKernel32.NewProc("FreeConsole")
	e6PipeSeq            atomic.Uint64
)

func requirePrivileged(t *testing.T) {
	t.Helper()
	tok := windows.GetCurrentProcessToken()
	if !tok.IsElevated() {
		t.Fatalf("privileged e2e006 suite requires elevated Administrator or LocalSystem")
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
	t.Fatalf("privileged e2e006 suite requires Administrator or LocalSystem membership")
}

func exeSuffix() string { return ".exe" }

func endpointFlag() string { return "--pipe" }

func adminEndpointFlag() string { return "--admin-pipe" }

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
	return fmt.Sprintf(`\\.\pipe\trellis-test-e6-%s-%d-%d`, name, os.Getpid(), e6PipeSeq.Add(1))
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

// LXD is Linux-only; Windows does not run LXD containers locally.
type lxdBox struct{}

func lxdEnabled() bool                                            { return false }
func launchLXDBox(t *testing.T, _ string) *lxdBox                 { t.Helper(); return nil }
func (*lxdBox) delete()                                           {}
func (*lxdBox) stopForce(t *testing.T)                            { t.Helper() }
func (*lxdBox) start(t *testing.T)                                { t.Helper() }
func (*lxdBox) pushFile(t *testing.T, _, _ string, _ os.FileMode) { t.Helper() }
func (*lxdBox) pullFile(t *testing.T, _, _ string)                { t.Helper() }
func (*lxdBox) exec(...string) (string, error)                    { return "", fmt.Errorf("lxd unsupported on windows") }
func (*lxdBox) mustExec(t *testing.T, _ ...string) string         { t.Helper(); return "" }
func (*lxdBox) startDaemon(t *testing.T, _ string, _ ...string)   { t.Helper() }
func (*lxdBox) stopDaemon(string)                                 {}
