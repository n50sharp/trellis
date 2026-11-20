//go:build linux && privileged

package supervisor

import (
	"bytes"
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
	var usedCgroupFS bool
	if err := os.MkdirAll(cgRoot, 0o755); err != nil {
		// Fall back to temp dir if cgroupfs is read-only in container.
		cgRoot = filepath.Join(t.TempDir(), "trellis-test-cg")
	} else {
		usedCgroupFS = isCgroup2FS(cgRoot)
		t.Cleanup(func() {
			if usedCgroupFS {
				_ = os.Remove(filepath.Join(cgRoot, "trellis-test-agent:nobody"))
				_ = os.Remove(cgRoot)
			} else {
				_ = os.RemoveAll(cgRoot)
			}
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

func TestPrivilegedLaunchAtomicCgroupPlacement(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("privileged test requires root")
	}
	if !isCgroup2FS("/sys/fs/cgroup") {
		t.Skip("/sys/fs/cgroup is not cgroup2fs")
	}

	cgRoot := filepath.Join("/sys/fs/cgroup", "trellis-test-atomic-"+strconv.Itoa(os.Getpid()))
	if err := os.MkdirAll(cgRoot, 0o755); err != nil {
		t.Skipf("cannot create %s on cgroup2fs: %v", cgRoot, err)
	}
	principal := "trellis-test-atomic-agent"
	t.Cleanup(func() {
		_ = os.Remove(filepath.Join(cgRoot, principal))
		_ = os.Remove(cgRoot)
	})

	// Best-effort enable controllers on parent /sys/fs/cgroup if needed.
	_ = os.WriteFile("/sys/fs/cgroup/cgroup.subtree_control", []byte("+memory +pids +cpu"), 0o644)

	w := openTestLedger(t)
	l := NewLauncher(WithLedger(w), WithCgroupRoot(cgRoot))
	var stdout bytes.Buffer

	launch, err := l.Launch(t.Context(), Spec{
		Principal: principal,
		Kind:      KindAgent,
		OSUser:    "nobody",
		Exe:       "/bin/sh",
		Args:      []string{"-c", "cat /proc/$$/cgroup; sleep 10"},
		Env:       []string{"PATH=/bin:/usr/bin"},
		Caps: Caps{
			MemBytes: 64 * 1024 * 1024,
			Procs:    16,
			CPUPct:   50,
		},
		Stdout: &stdout,
	})
	if err != nil {
		t.Fatalf("Launch: %v", err)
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

	cgContent, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(launch.PID), "cgroup"))
	if err != nil {
		t.Fatalf("read /proc/%d/cgroup: %v", launch.PID, err)
	}
	if !strings.Contains(string(cgContent), principal) {
		t.Fatalf("/proc/%d/cgroup = %q, expected %q (atomic clone3 placement)", launch.PID, string(cgContent), principal)
	}
	if launch.Caps.CgroupPath == "" {
		t.Fatalf("expected non-empty CgroupPath, got %+v", launch.Caps)
	}
}
