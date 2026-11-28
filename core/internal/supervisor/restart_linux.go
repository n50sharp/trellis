//go:build linux

package supervisor

import (
	"context"
	"fmt"
	"os/exec"
	"strings"

	"trellis.dev/core/internal/errs"
)

func (m *osServiceManager) Restart(ctx context.Context, target RestartTarget) error {
	t, err := ValidateRestartTarget(string(target))
	if err != nil {
		return err
	}
	run := m.cfg.Exec
	if run == nil {
		run = runSystemctl
	}
	switch t {
	case RestartTargetAux:
		if m.cfg.AuxKeeper != nil {
			return m.cfg.AuxKeeper.RestartKind(ctx, KindAux)
		}
		if strings.TrimSpace(m.cfg.UnitAux) != "" {
			return run(ctx, "systemctl", m.systemctlArgs("restart", "--no-block", m.cfg.UnitAux)...)
		}
		return errs.New(errs.E_UNAVAILABLE, "aux is not supervised by core keeper")
	case RestartTargetAll:
		// --no-block lets trellisd flush its RPC/HTTP reply before systemd sends SIGTERM.
		return run(ctx, "systemctl", m.systemctlArgs("restart", "--no-block", m.cfg.UnitBoot)...)
	default:
		return fmt.Errorf("unsupported restart target %q", target)
	}
}

// systemctlArgs adds --user for an R33 user-level install (systemd --user units).
func (m *osServiceManager) systemctlArgs(args ...string) []string {
	if m.cfg.UserUnits {
		return append([]string{"--user"}, args...)
	}
	return args
}

func runSystemctl(ctx context.Context, name string, args ...string) error {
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
