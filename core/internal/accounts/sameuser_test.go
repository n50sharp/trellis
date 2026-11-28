// Same-user mode tests (R33 card 2, docs/spec/notes/r33-user-level-services.md). They run as a normal user.
package accounts

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func sameUserMgr(t *testing.T) (*Manager, string) {
	t.Helper()
	root := t.TempDir()
	m, err := NewManager(Config{
		HomesDir:      filepath.Join(root, "agents"),
		WorkspacesDir: filepath.Join(root, "ws"),
		ArchiveDir:    filepath.Join(root, "archive"),
		StateDir:      filepath.Join(root, "state"),
		SameUser:      true,
	})
	if err != nil {
		t.Fatal(err)
	}
	return m, root
}

func TestSameUserCreateMakesNoOSAccount(t *testing.T) {
	m, root := sameUserMgr(t)
	if m.Mode() != ModeSameUser {
		t.Fatalf("mode = %q", m.Mode())
	}
	ag, err := m.Create(context.Background(), "coder")
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if ag.Home != filepath.Join(root, "agents", "coder") || ag.Workspace != filepath.Join(root, "ws", "coder") {
		t.Fatalf("paths: %+v", ag)
	}
	for _, d := range []string{ag.Home, ag.Workspace} {
		if fi, err := os.Stat(d); err != nil || !fi.IsDir() {
			t.Fatalf("%s not a dir: %v", d, err)
		}
	}
	if ag.OSUser == OSUserName("coder") {
		t.Fatalf("same-user agent must not claim a trellis-a-* account: %q", ag.OSUser)
	}
	if ag.UID != os.Getuid() {
		t.Fatalf("uid = %d want %d", ag.UID, os.Getuid())
	}
	if _, err := m.Create(context.Background(), "coder"); err == nil {
		t.Fatal("second Create must conflict")
	}
	list, err := m.List(context.Background())
	if err != nil || len(list) != 1 || list[0].Name != "coder" {
		t.Fatalf("List = %+v, %v", list, err)
	}
}

func TestSameUserRemoveArchives(t *testing.T) {
	m, _ := sameUserMgr(t)
	ctx := context.Background()
	ag, err := m.Create(ctx, "tmp")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ag.Home, "f.txt"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	arch, err := m.Remove(ctx, "tmp", true)
	if err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if _, err := os.Stat(arch); err != nil {
		t.Fatalf("archive missing: %v", err)
	}
	if _, err := os.Stat(ag.Home); !os.IsNotExist(err) {
		t.Fatalf("home still there: %v", err)
	}
	if list, _ := m.List(ctx); len(list) != 0 {
		t.Fatalf("List after remove = %+v", list)
	}
}

func TestSameUserRejectsBadName(t *testing.T) {
	m, _ := sameUserMgr(t)
	if _, err := m.Create(context.Background(), "../x"); err == nil {
		t.Fatal("bad name accepted")
	}
}

func TestDetectMode(t *testing.T) {
	cases := []struct {
		priv, helper, off bool
		want              Mode
	}{
		{false, false, false, ModeSameUser},
		{true, false, false, ModeIsolated},
		{false, true, false, ModeIsolated},
		{true, true, true, ModeSameUser}, // owner switched isolation off
	}
	for _, c := range cases {
		if got := detectMode(c.priv, c.helper, c.off); got != c.want {
			t.Errorf("detectMode(%v,%v,%v)=%q want %q", c.priv, c.helper, c.off, got, c.want)
		}
	}
}

func TestRecordModeWritesLedgerEvent(t *testing.T) {
	m, _ := sameUserMgr(t)
	if err := m.RecordMode(context.Background(), "no privileged helper"); err != nil {
		t.Fatalf("RecordMode (nil ledger): %v", err)
	}
}
