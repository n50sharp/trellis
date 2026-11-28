//go:build linux

// Isolation mode on Linux (R33 card 4b): a normal-user core cannot chown the agent socket, so the admin helper
// grants the agent account access (acl.apply) instead.
package proc

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/priv"
)

type fakeACL struct{ path, account, rights string }

func (f *fakeACL) ApplyACL(_ context.Context, path, account, rights string) error {
	f.path, f.account, f.rights = path, account, rights
	return nil
}

func TestListenOSIsolationUsesHelperACL(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root can chown; the EPERM path needs a normal user")
	}
	other := os.Getuid() + 1 // chown to another uid is EPERM for a normal user
	ag := accounts.Agent{Name: "a", OSUser: "trellis-a-a", UID: other, GID: other}
	path := filepath.Join(t.TempDir(), "core", "agent-a.sock")

	s := &Service{Ctx: context.Background()}
	_, _, err := s.listenOS(ag, path)
	if err == nil || !strings.Contains(err.Error(), "chown") {
		t.Fatalf("no helper: err = %v, want chown error", err)
	}
	_ = os.Remove(path)

	f := &fakeACL{}
	s.ACL = f
	ln, check, err := s.listenOS(ag, path)
	if err != nil {
		t.Fatalf("with helper: %v", err)
	}
	defer ln.Close()
	if f.path != path || f.account != "trellis-a-a" || f.rights != priv.RightWrite {
		t.Fatalf("acl call = %+v", f)
	}
	if fi, _ := os.Stat(path); fi.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %v", fi.Mode())
	}
	if check == nil {
		t.Fatal("no peer check")
	}
}
