//go:build windows

package boot

import (
	"context"
	"errors"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
	"os"
	"os/exec"
	"syscall"
	"time"
)

const (
	coreExeName = "trellisd.exe"
	ServiceName = "TrellisBoot"
)

func installExe(corePath, backupPath string, data []byte) error {
	moved := exists(corePath)
	if moved {
		if err := retrySharing(func() error { return os.Rename(corePath, backupPath) }); err != nil {
			return err
		}
	}
	err := retrySharing(func() error { return os.WriteFile(corePath, data, 0755) })
	if err != nil && moved {
		_ = os.Remove(corePath) // never leave the bin dir without trellisd.exe: put the old one back
		_ = retrySharing(func() error { return os.Rename(backupPath, corePath) })
	}
	return err
}
func swapCore(corePath, nextPath, lkgPath string, nextBytes []byte) error {
	err := installExe(corePath, lkgPath, nextBytes)
	if err == nil {
		_ = os.Remove(nextPath)
	}
	return err
}
func restoreCore(corePath, lkgPath string) error {
	b, err := os.ReadFile(lkgPath)
	if err == nil {
		if err = installExe(corePath, corePath+".bad", b); err == nil {
			_ = os.Remove(lkgPath)
			_ = os.Remove(corePath + ".bad")
		}
	}
	return err
}
func retrySharing(fn func() error) (err error) {
	for i := 0; i <= 10; i++ {
		var e windows.Errno
		if err = fn(); err == nil || !errors.As(err, &e) || (e != windows.ERROR_SHARING_VIOLATION && e != windows.ERROR_LOCK_VIOLATION) || i == 10 {
			return err
		}
		time.Sleep(200 * time.Millisecond)
	}
	return err
}
func prepareCoreCmd(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NEW_PROCESS_GROUP}
}
func sdNotify(_, _ string) error      { return nil }
func IsWindowsService() (bool, error) { return svc.IsWindowsService() }
func RunService(name string, cfg Config) error {
	def(&name, ServiceName)
	return svc.Run(name, &scmHandler{cfg: cfg})
}
func signalTerm(cmd *exec.Cmd) {
	if cmd.Process == nil {
		return
	}
	pid := uint32(cmd.Process.Pid)
	if windows.GenerateConsoleCtrlEvent(windows.CTRL_BREAK_EVENT, pid) != nil {
		k32 := windows.NewLazySystemDLL("kernel32.dll")
		if r, _, _ := k32.NewProc("AttachConsole").Call(uintptr(pid)); r != 0 {
			_ = windows.GenerateConsoleCtrlEvent(windows.CTRL_BREAK_EVENT, pid)
			_, _, _ = k32.NewProc("FreeConsole").Call()
		}
	}
}

type scmHandler struct{ cfg Config }

func (h *scmHandler) Execute(_ []string, r <-chan svc.ChangeRequest, s chan<- svc.Status) (bool, uint32) {
	s <- svc.Status{State: svc.StartPending}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	h.cfg.Ctx = ctx
	errCh := make(chan error, 1)
	go func() { errCh <- Run(h.cfg) }()
	s <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	for {
		select {
		case req := <-r:
			if req.Cmd == svc.Interrogate {
				s <- req.CurrentStatus
			} else if req.Cmd == svc.Stop || req.Cmd == svc.Shutdown {
				s <- svc.Status{State: svc.StopPending, WaitHint: 10000}
				cancel()
				<-errCh
				return false, 0
			}
		case err := <-errCh:
			if err != nil {
				return false, 1
			}
			return false, 0
		}
	}
}
func withMgr(name string, fn func(*mgr.Mgr, string) error) error {
	def(&name, ServiceName)
	m, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer m.Disconnect()
	return fn(m, name)
}
func InstallService(name, exePath string, args ...string) error {
	return withMgr(name, func(m *mgr.Mgr, n string) error {
		s, err := m.CreateService(n, exePath, mgr.Config{
			ServiceType: windows.SERVICE_WIN32_OWN_PROCESS, StartType: mgr.StartAutomatic, ErrorControl: mgr.ErrorNormal,
			ServiceStartName: "LocalSystem", DisplayName: "Trellis Boot Shim", Description: "Trellis Harness core boot shim",
		}, args...)
		if err != nil {
			return err
		}
		defer s.Close()
		a := mgr.RecoveryAction{Type: mgr.ServiceRestart, Delay: 5 * time.Second}
		if err := s.SetRecoveryActions([]mgr.RecoveryAction{a, a, a}, windows.INFINITE); err != nil {
			return err
		}
		return s.SetRecoveryActionsOnNonCrashFailures(true)
	})
}
func UninstallService(name string) error {
	return withMgr(name, func(m *mgr.Mgr, n string) error {
		s, err := m.OpenService(n)
		if err != nil {
			return err
		}
		defer s.Close()
		if st, err := s.Query(); err == nil && st.State != svc.Stopped {
			_, _ = s.Control(svc.Stop)
			for d := time.Now().Add(10 * time.Second); time.Now().Before(d) && st.State != svc.Stopped; time.Sleep(100 * time.Millisecond) {
				if st, err = s.Query(); err != nil {
					break
				}
			}
		}
		return s.Delete()
	})
}
