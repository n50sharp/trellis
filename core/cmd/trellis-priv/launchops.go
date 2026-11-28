package main

// launch.as for the helper (R33 card 4b). Linux wraps the agent runtime in the same bwrap/Landlock view the system
// install uses, then drops to the account's uid/gid (supervisor.Launcher). Windows logs the account on with a fresh password the helper
// sets for each launch (never stored) and runs it in a Job Object.

import (
	"context"
	"fmt"
	"path/filepath"
	"runtime"
	"sync"

	"trellis.dev/core/internal/priv"
	"trellis.dev/core/internal/sandbox"
	"trellis.dev/core/internal/supervisor"
)

type launchOps struct {
	l                *supervisor.Launcher
	mech             sandbox.Mechanism
	selfExe, auxRoot string
	password         func(account string) (string, error) // Windows only
	mu               sync.Mutex
	ids              map[int]string // pid -> launch id: only the helper's own children
}

func newLaunchOps(c common) (*launchOps, priv.LaunchPolicy) {
	o := &launchOps{l: supervisor.NewLauncher(), selfExe: c.trellisd, auxRoot: c.auxRoot, ids: map[int]string{}}
	if runtime.GOOS == "linux" {
		if cfg, err := sandbox.LoadConfig(c.sandboxConfig); err != nil {
			o.mech = sandbox.Mechanism{Name: sandbox.ModeNone, Reason: err.Error()}
		} else {
			o.mech = sandbox.ProbeMode(cfg.Linux.Mode)
		}
	}
	return o, priv.LaunchPolicy{Root: c.root, NodeExe: c.node, AuxRoot: c.auxRoot}
}

func (o *launchOps) Launch(ctx context.Context, sp priv.LaunchSpec) (int, error) {
	exe, args := sp.Argv[0], sp.Argv[1:]
	// Kind aux: the core already put its TRELLIS_LAUNCH_ID in Env; the launcher must not add its own.
	spec := supervisor.Spec{Principal: "agent:" + sp.Account, Kind: supervisor.KindAux, OSUser: sp.Account, Env: sp.Env, Dir: sp.Cwd}
	var err error
	if runtime.GOOS != "linux" {
		spec.Password, err = o.password(sp.Account)
	} else if o.mech.Name == sandbox.ModeNone || o.mech.Name == "" {
		err = fmt.Errorf("no agent sandbox, refusing to launch: %s", o.mech.Reason)
	} else {
		ro := []string{filepath.Dir(exe), o.auxRoot}
		if real, e := filepath.EvalSymlinks(exe); e == nil {
			ro = append(ro, filepath.Dir(real))
		}
		view := sandbox.View{Workspace: sp.Cwd, Home: priv.EnvValue(sp.Env, "HOME"), ReadOnly: ro, AgentSocket: priv.EnvValue(sp.Env, "TRELLIS_CORE_SOCKET")}
		exe, args, err = sandbox.WrapExec(o.mech, view, o.selfExe, exe, args)
	}
	if err != nil {
		return 0, err
	}
	spec.Exe, spec.Args = exe, args
	l, err := o.l.Launch(ctx, spec)
	if err != nil {
		return 0, err
	}
	o.mu.Lock()
	o.ids[l.PID] = l.ID
	o.mu.Unlock()
	return l.PID, nil
}

func (o *launchOps) get(pid int) (*supervisor.Launch, error) {
	o.mu.Lock()
	id, ok := o.ids[pid]
	o.mu.Unlock()
	if l, found := o.l.Get(id); ok && found {
		return l, nil
	}
	return nil, fmt.Errorf("pid %d is not a process this helper started", pid)
}

func (o *launchOps) Stop(_ context.Context, pid int, kill bool) error {
	l, err := o.get(pid)
	if err != nil {
		return err
	}
	sig := supervisor.SignalStop
	if kill {
		sig = supervisor.SignalKill
	}
	return o.l.Signal(l.ID, sig)
}

func (o *launchOps) Stat(_ context.Context, pid int) (bool, int, error) {
	l, err := o.get(pid)
	if err != nil {
		return false, 0, err
	}
	code := 0
	if l.ExitCode != nil {
		code = *l.ExitCode
	}
	return l.State == supervisor.StateRunning, code, nil
}
