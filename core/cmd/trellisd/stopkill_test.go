package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"trellis.dev/core/internal/supervisor"
)

func TestKillStopCgroups(t *testing.T) {
	run, done, unenforced := t.TempDir(), t.TempDir(), t.TempDir()
	killStopCgroups([]*supervisor.Launch{
		{ID: "a", State: supervisor.StateRunning, Caps: supervisor.AppliedCaps{Enforced: true, CgroupPath: run}},
		{ID: "b", State: supervisor.StateExited, Caps: supervisor.AppliedCaps{Enforced: true, CgroupPath: done}},
		{ID: "c", State: supervisor.StateRunning, Caps: supervisor.AppliedCaps{Enforced: false, CgroupPath: unenforced}},
		{ID: "d", State: supervisor.StateRunning},
	})
	if b, err := os.ReadFile(filepath.Join(run, "cgroup.kill")); err != nil || string(b) != "1" {
		t.Fatalf("running enforced launch: cgroup.kill = %q, %v", b, err)
	}
	for _, d := range []string{done, unenforced} {
		if _, err := os.Stat(filepath.Join(d, "cgroup.kill")); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("cgroup.kill written in %s: %v", d, err)
		}
	}
}
