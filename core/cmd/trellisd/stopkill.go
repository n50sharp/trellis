package main

import (
	"os"
	"path/filepath"

	"trellis.dev/core/internal/supervisor"
)

// killStopCgroups writes cgroup.kill in the enforced cgroup dir of every running launch on an emergency stop
// (kill_inflight): sandboxed children such as a pane's Chromium (bwrap --new-session) leave the launch's process
// group, so the group SIGKILL misses them (e2e008 S08). Only the stop path does this: the dir is per principal
// (trellis-agents.slice/agent_<name>), so a plain proc.signal kill of one pane must not kill the agent beside it.
func killStopCgroups(launches []*supervisor.Launch) {
	for _, l := range launches {
		if l.State == supervisor.StateRunning && l.Caps.Enforced && l.Caps.CgroupPath != "" {
			_ = os.WriteFile(filepath.Join(l.Caps.CgroupPath, "cgroup.kill"), []byte("1"), 0o644)
		}
	}
}
