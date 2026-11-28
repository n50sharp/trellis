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
		run = runWinCmd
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
		script := fmt.Sprintf(
			"sc.exe stop %s & timeout /t 2 /nobreak >nul & sc.exe start %s",
			m.cfg.WinServiceBoot, m.cfg.WinServiceBoot,
		)
		if m.cfg.AuxKeeper == nil && strings.TrimSpace(m.cfg.WinTaskAux) != "" {
			script += fmt.Sprintf(" & schtasks.exe /End /TN %s & schtasks.exe /Run /TN %s", m.cfg.WinTaskAux, m.cfg.WinTaskAux)
		}
		return detached("cmd.exe", "/c", script)
	default:
		return fmt.Errorf("unsupported restart target %q", target)
	}
}

func runWinCmd(ctx context.Context, name string, args ...string) error {
	out, err := exec.CommandContext(ctx, name, args...).CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			return fmt.Errorf("%s %s: %w", name, strings.Join(args, " "), err)
		}
		return fmt.Errorf("%s %s: %w: %s", name, strings.Join(args, " "), err, msg)
	}
	return nil
}

func startDetachedWinCmd(name string, args ...string) error {
	cmd := exec.Command(name, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: windows.CREATE_NEW_PROCESS_GROUP | windows.DETACHED_PROCESS,
	}
	return cmd.Start()
}
