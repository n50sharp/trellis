//go:build linux

// Same-user mode in proc (R33 card 2): no sandbox mechanism does not refuse, and the Spec carries SameUser.
package proc

import (
	"strings"
	"sync/atomic"
	"testing"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/sandbox"
	"trellis.dev/core/internal/supervisor"
)

func TestSameUserBuildSpecNoSandboxLogsOnce(t *testing.T) {
	dir := t.TempDir()
	var logs atomic.Int32
	s := &Service{
		SameUser: true,
		Sandbox:  sandbox.Mechanism{Name: sandbox.ModeNone, Reason: "userns disabled"},
		Logf: func(f string, a ...any) {
			if strings.Contains(f, "no agent sandbox") {
				logs.Add(1)
			}
		},
	}
	plan := &launchPlan{
		agent:   accounts.Agent{Name: "coder", OSUser: "me", Home: dir, Workspace: dir},
		nodeExe: "/usr/bin/node",
		argv:    []string{"node", "/aux/agent.js"},
		auxRoot: dir,
	}
	for i := 0; i < 2; i++ {
		spec, err := s.buildSpec(plan, supervisor.Caps{})
		if err != nil {
			t.Fatalf("buildSpec: %v", err)
		}
		if !spec.SameUser || spec.Exe != "/usr/bin/node" || len(spec.Args) != 1 {
			t.Fatalf("spec = %+v", spec)
		}
	}
	if logs.Load() != 1 {
		t.Fatalf("logged %d times, want once", logs.Load())
	}
}

func TestIsolatedBuildSpecNoSandboxStillRefuses(t *testing.T) {
	dir := t.TempDir()
	s := &Service{Sandbox: sandbox.Mechanism{Name: sandbox.ModeNone, Reason: "x"}}
	plan := &launchPlan{
		agent:   accounts.Agent{Name: "coder", OSUser: "me", Home: dir, Workspace: dir},
		nodeExe: "/usr/bin/node",
		argv:    []string{"node", "/aux/agent.js"},
		auxRoot: dir,
	}
	if _, err := s.buildSpec(plan, supervisor.Caps{}); err == nil {
		t.Fatal("isolated mode must stay fail-closed without a sandbox")
	}
}
