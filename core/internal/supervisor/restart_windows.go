//go:build windows

package supervisor

import (
	"context"
	"fmt"
	"os/exec"
	"strings"
	"syscall"

	"golang.org/x/sys/windows"
)

func (m *osServiceManager) Restart(ctx context.Context, target RestartTarget) error {
	t, err := ValidateRestartTarget(string(target))
	if err != nil {
		return err
	}
	run := m.cfg.Exec
	if run == nil {
		run = runCmd
	}
	detached := m.cfg.StartDetached
	if detached == nil {
		detached = startDetachedWinCmd
	}
	switch t {
	case RestartTargetAux:
		if m.cfg.AuxKeeper != nil {
			return m.cfg.AuxKeeper.RestartKind(ctx, KindAux)
		}
		// Detached so aux-node / trellisd can flush the HTTP/RPC reply before schtasks /End kills aux.
		script := fmt.Sprintf(
			"schtasks.exe /End /TN %s & schtasks.exe /Run /TN %s",
			m.cfg.WinTaskAux, m.cfg.WinTaskAux,
		)
		return detached("cmd.exe", "/c", script)
	case RestartTargetAll:
		// Detached so TrellisBoot stopping trellisd.exe does not kill the restart script mid-way.
		script := windowsRestartAllScript(m.cfg.WinServiceBoot, m.cfg.WinTaskAux, m.cfg.AuxKeeper == nil && strings.TrimSpace(m.cfg.WinTaskAux) != "")
		return detached("cmd.exe", "/c", script)
	default:
		return fmt.Errorf("unsupported restart target %q", target)
	}
}

func startDetachedWinCmd(name string, args ...string) error {
	cmd := exec.Command(name, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: windows.CREATE_NEW_PROCESS_GROUP | windows.DETACHED_PROCESS,
	}
	return cmd.Start()
}
