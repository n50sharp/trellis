//go:build linux && privileged

package supervisor

import (
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestPrivilegedLaunchAsNobodyVerifyProcStatus(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("privileged test requires root")
	}

	nobody, err := user.Lookup("nobody")
	if err != nil {
		t.Fatalf("user.Lookup(nobody): %v", err)
	}

	// Use a dedicated trellis-test- cgroup root inside temp dir or cgroupfs and clean up.
	cgRoot := filepath.Join("/sys/fs/cgroup", "trellis-test-supervisor-"+strconv.Itoa(os.Getpid()))
	if err := os.MkdirAll(cgRoot, 0o755); err != nil {
		// Fall back to temp dir if cgroupfs is read-only in container.
		cgRoot = filepath.Join(t.TempDir(), "trellis-test-cg")
	} else {
		t.Cleanup(func() {
			_ = os.RemoveAll(cgRoot)
		})
	}

	w := openTestLedger(t)
	l := NewLauncher(WithLedger(w), WithCgroupRoot(cgRoot))

	launch, err := l.Launch(t.Context(), Spec{
		Principal: "trellis-test-agent:nobody",
		Kind:      KindAgent,
		OSUser:    "nobody",
		Exe:       "/bin/sh",
		Args:      []string{"-c", "sleep 15"},
		Env:       []string{"PATH=/bin:/usr/bin"},
	})
	if err != nil {
		t.Fatalf("Launch as nobody: %v", err)
	}
	t.Cleanup(func() {
		_ = l.Signal(launch.ID, SignalKill)
		if ch, err := l.Watch(launch.ID); err == nil {
			select {
			case <-ch:
			case <-time.After(2 * time.Second):
			}
		}
	})

	statusPath := filepath.Join("/proc", strconv.Itoa(launch.PID), "status")
	raw, err := os.ReadFile(statusPath)
	if err != nil {
		t.Fatalf("read %s: %v", statusPath, err)
	}

	var uidLine, gidLine string
	for _, line := range strings.Split(string(raw), "\n") {
		if strings.HasPrefix(line, "Uid:") {
			uidLine = line
		} else if strings.HasPrefix(line, "Gid:") {
			gidLine = line
		}
	}
	if uidLine == "" || gidLine == "" {
		t.Fatalf("missing Uid/Gid in %s:\n%s", statusPath, string(raw))
	}

	uidFields := strings.Fields(uidLine)
	gidFields := strings.Fields(gidLine)
	if len(uidFields) < 5 || len(gidFields) < 5 {
		t.Fatalf("unexpected Uid/Gid lines: %q / %q", uidLine, gidLine)
	}
	for i := 1; i <= 4; i++ {
		if uidFields[i] != nobody.Uid {
			t.Fatalf("Uid field[%d] = %q, want %q (%q)", i, uidFields[i], nobody.Uid, uidLine)
		}
		if gidFields[i] != nobody.Gid {
			t.Fatalf("Gid field[%d] = %q, want %q (%q)", i, gidFields[i], nobody.Gid, gidLine)
		}
	}

	got, ok := l.Lookup(launch.PID)
	if !ok || got.OSUser != "nobody" {
		t.Fatalf("Lookup(%d) = (%+v, %v), want OSUser=nobody", launch.PID, got, ok)
	}
}
