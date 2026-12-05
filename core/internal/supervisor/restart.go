// R34 (v0.10.5): core-mediated restart through the OS service manager (systemd on Linux,
// Windows SCM service TrellisBoot + scheduled task TrellisAux on Windows).
package supervisor

import (
	"context"
	"fmt"
	"strings"

	"trellis.dev/core/internal/errs"
)

// RestartTarget selects which part of Trellis to restart.
type RestartTarget string

const (
	// RestartTargetAux restarts only the aux runtime (agents, chat, panes).
	RestartTargetAux RestartTarget = "aux"
	// RestartTargetAll restarts both core (TrellisBoot) and aux.
	RestartTargetAll RestartTarget = "all"
)

// ValidateRestartTarget normalizes and validates a restart target string.
func ValidateRestartTarget(raw string) (RestartTarget, error) {
	switch RestartTarget(strings.TrimSpace(strings.ToLower(raw))) {
	case RestartTargetAux:
		return RestartTargetAux, nil
	case RestartTargetAll:
		return RestartTargetAll, nil
	default:
		return "", errs.New(errs.EBadRequest, fmt.Sprintf("invalid restart target %q (want aux or all)", raw))
	}
}

// ServiceManager restarts Trellis services through the platform service manager
// without killing processes blindly.
type ServiceManager interface {
	Restart(ctx context.Context, target RestartTarget) error
}

// ServiceManagerConfig configures the OS service manager names, optional Keeper for KindAux, and test hooks.
type ServiceManagerConfig struct {
	AuxKeeper *Keeper
	UnitBoot  string
	UnitAux   string
	// UserUnits: Linux user-level install (R33) - run systemctl --user.
	UserUnits      bool
	WinServiceBoot string
	WinTaskAux     string
	// Exec runs a command synchronously and waits for it to finish.
	Exec func(ctx context.Context, name string, args ...string) error
	// StartDetached starts a command detached so a self-restart does not kill the helper mid-flight.
	StartDetached func(name string, args ...string) error
}

type osServiceManager struct {
	cfg ServiceManagerConfig
}

// NewServiceManager returns a ServiceManager backed by Keeper (for KindAux when provided) and
// systemd (Linux) or SCM + Task Scheduler (Windows).
func NewServiceManager(cfg ServiceManagerConfig) ServiceManager {
	if strings.TrimSpace(cfg.UnitBoot) == "" {
		cfg.UnitBoot = "trellis-boot.service"
	}
	if strings.TrimSpace(cfg.WinServiceBoot) == "" {
		cfg.WinServiceBoot = "TrellisBoot"
	}
	if strings.TrimSpace(cfg.WinTaskAux) == "" {
		cfg.WinTaskAux = "TrellisAux"
	}
	// Linux installs (packaging, e2e rig, the live minion) run aux as its own unit trellis-aux.service.
	if cfg.AuxKeeper == nil && strings.TrimSpace(cfg.UnitAux) == "" {
		cfg.UnitAux = "trellis-aux.service"
	}
	return &osServiceManager{cfg: cfg}
}

// windowsRestartAllScript builds the cmd.exe line for "restart everything" on Windows (R113i, F5).
// Aux is ended first and core stopped after it, so aux never keeps calling a core that is already gone
// (that logged "read EPIPE" about ten times, test A23); then core starts, then aux. With a core-kept aux
// (auxTask false) stopping the service ends aux with it, so only the service is touched.
// It lives here, not in restart_windows.go, so its order is unit-tested on every OS.
func windowsRestartAllScript(serviceBoot, taskAux string, auxTask bool) string {
	var parts []string
	if auxTask {
		parts = append(parts, fmt.Sprintf("schtasks.exe /End /TN %s", taskAux))
	}
	parts = append(parts,
		fmt.Sprintf("sc.exe stop %s", serviceBoot),
		"timeout /t 2 /nobreak >nul",
		fmt.Sprintf("sc.exe start %s", serviceBoot),
	)
	if auxTask {
		parts = append(parts, fmt.Sprintf("schtasks.exe /Run /TN %s", taskAux))
	}
	return strings.Join(parts, " & ")
}
