//go:build privileged && linux

package stop

import (
	"context"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func TestStopFilePrivilegedLinuxOwnership(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("privileged test requires root")
	}
	dir, err := os.MkdirTemp("", "trellis-test-stop-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })

	stateDir := filepath.Join(dir, "core")
	st, err := NewStore(Config{StateDir: stateDir})
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Set(context.Background(), "admin", true); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(st.Path())
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("perm = %04o, want 0600", info.Mode().Perm())
	}
	stat := info.Sys().(*syscall.Stat_t)
	if stat.Uid != 0 || stat.Gid != 0 {
		t.Fatalf("uid:gid = %d:%d, want 0:0", stat.Uid, stat.Gid)
	}
}
