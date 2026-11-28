package supervisor

// Remote launch (R33 card 4b): with isolation on, agents are started by the admin helper `trellis-priv` as their own
// OS account, not by this process. The helper builds the sandbox and drops to the account; here we only hand it the
// plain argv (node, agent entry, args), watch the pid and stop it. priv.Client satisfies Remote.

import (
	"context"
	"fmt"
	"time"

	"trellis.dev/core/internal/errs"
)

// Remote is the helper's launch side.
type Remote interface {
	LaunchAs(ctx context.Context, account string, argv, env []string, cwd string) (int, error)
	StopProcess(ctx context.Context, pid int, kill bool) error
	ProcessState(ctx context.Context, pid int) (running bool, exitCode int, err error)
}

// WithRemote makes every agent launch (not SameUser) go through r. nodeExe is the runtime agents run on: the launch
// the caller built is sandbox-wrapped for this process, so the plain argv is recovered from it (it starts at nodeExe).
func WithRemote(r Remote, nodeExe string) LauncherOption {
	return func(l *Launcher) { l.remote, l.nodeExe = r, nodeExe }
}

func (l *Launcher) remoteLaunch(ctx context.Context, spec Spec) (int, AppliedCaps, error) {
	argv := append([]string{spec.Exe}, spec.Args...)
	if spec.Exe != l.nodeExe { // sandbox-wrapped: the plain argv follows the last "--" before nodeExe
		argv = nil
		for i := 1; i < len(spec.Args) && argv == nil; i++ {
			if spec.Args[i-1] == "--" && spec.Args[i] == l.nodeExe {
				argv = spec.Args[i:]
			}
		}
	}
	if len(argv) == 0 {
		return 0, AppliedCaps{}, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("supervisor: launch is not the agent runtime %q", l.nodeExe))
	}
	pid, err := l.remote.LaunchAs(ctx, spec.OSUser, argv, spec.Env, spec.Dir)
	if err != nil {
		return 0, AppliedCaps{}, errs.New(errs.E_UNAVAILABLE, fmt.Sprintf("supervisor: admin helper launch: %v", err))
	}
	return pid, AppliedCaps{Note: "caps not enforced: agent runs under the admin helper"}, nil
}

// remoteWait polls the helper until the process is gone (or the helper is, five failed answers in a row).
func (l *Launcher) remoteWait(pid int) (int, string, error) {
	for fails := 0; ; time.Sleep(500 * time.Millisecond) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		running, code, err := l.remote.ProcessState(ctx, pid)
		cancel()
		if err == nil && !running {
			return code, "", nil
		} else if err == nil {
			fails = 0
		} else if fails++; fails >= 5 {
			return -1, "", err
		}
	}
}

func (l *Launcher) remoteSignal(pid int, sig Signal) error {
	if sig != SignalStop && sig != SignalKill {
		return errs.New(errs.E_UNAVAILABLE, fmt.Sprintf("supervisor: %s is not available for agents under the admin helper", sig))
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return l.remote.StopProcess(ctx, pid, sig == SignalKill)
}
