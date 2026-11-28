// Admin-helper path tests (R33 card 4a). They run as a normal user with a fake helper and a real ledger.
package accounts

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/priv"
)

type fakeHelper struct {
	creates, deletes []string
	acls             [][3]string
	failACLAt        int // 1-based; 0 = never
	failCreate       error
}

func (f *fakeHelper) CreateAccount(_ context.Context, n string) (priv.Response, error) {
	if f.failCreate != nil {
		return priv.Response{}, f.failCreate
	}
	f.creates = append(f.creates, n)
	return priv.Response{OK: true, UID: 4242, GID: 4243}, nil
}
func (f *fakeHelper) DeleteAccount(_ context.Context, n string) error {
	f.deletes = append(f.deletes, n)
	return nil
}
func (f *fakeHelper) ApplyACL(_ context.Context, p, a, r string) error {
	f.acls = append(f.acls, [3]string{p, a, r})
	if f.failACLAt != 0 && len(f.acls) == f.failACLAt {
		return errors.New("setfacl failed")
	}
	return nil
}

func helperMgr(t *testing.T, h PrivHelper, sameUser bool) (*Manager, string, *ledger.Writer) {
	t.Helper()
	root := t.TempDir()
	w, err := ledger.Open(filepath.Join(root, "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { w.Close() })
	m, err := NewManager(Config{
		HomesDir: filepath.Join(root, "agents"), WorkspacesDir: filepath.Join(root, "ws"),
		ArchiveDir: filepath.Join(root, "archive"), StateDir: filepath.Join(root, "state"),
		Ledger: w, SameUser: sameUser, Helper: h,
	})
	if err != nil {
		t.Fatal(err)
	}
	return m, root, w
}

func TestCreateUsesHelperWhenPresent(t *testing.T) {
	h := &fakeHelper{}
	m, root, w := helperMgr(t, h, false)
	if !m.UsesHelper() || m.Mode() != ModeIsolated {
		t.Fatalf("mode %q helper %v", m.Mode(), m.UsesHelper())
	}
	ag, err := m.Create(context.Background(), "coder")
	if err != nil {
		t.Fatal(err)
	}
	if len(h.creates) != 1 || h.creates[0] != "trellis-a-coder" || ag.OSUser != "trellis-a-coder" || ag.UID != 4242 || ag.GID != 4243 {
		t.Fatalf("creates=%v ag=%+v", h.creates, ag)
	}
	for _, d := range []string{ag.Home, ag.Workspace} {
		if fi, err := os.Stat(d); err != nil || !fi.IsDir() {
			t.Fatalf("%s: %v", d, err)
		}
	}
	want := [][3]string{
		{filepath.Join(root, "agents"), "trellis-a-coder", "read"},
		{filepath.Join(root, "ws"), "trellis-a-coder", "read"},
		{ag.Home, "trellis-a-coder", "write"},
		{ag.Workspace, "trellis-a-coder", "write"},
	}
	if len(h.acls) != len(want) {
		t.Fatalf("acls = %v", h.acls)
	}
	for i := range want {
		if h.acls[i] != want[i] {
			t.Errorf("acl %d = %v want %v", i, h.acls[i], want[i])
		}
	}
	// every helper call is in the ledger as a request and an answer, then agent.created
	evs, err := w.Read(1, 50)
	if err != nil {
		t.Fatal(err)
	}
	var kinds []string
	for _, e := range evs {
		kinds = append(kinds, e.Kind)
	}
	if len(kinds) != 11 || kinds[0] != KindPrivRequest || kinds[1] != KindPrivAnswer || kinds[10] != KindAgentCreated {
		t.Fatalf("kinds = %v", kinds)
	}
	if err := w.Verify(1); err != nil {
		t.Fatal(err)
	}
}

func TestSameUserWhenNoHelper(t *testing.T) {
	m, _, _ := helperMgr(t, nil, true)
	if m.UsesHelper() || m.Mode() != ModeSameUser {
		t.Fatal("same-user mode must not use a helper")
	}
	if _, err := m.Create(context.Background(), "coder"); err != nil {
		t.Fatal(err)
	}
}

func TestSameUserIgnoresHelperEvenIfGiven(t *testing.T) {
	h := &fakeHelper{}
	m, _, _ := helperMgr(t, h, true)
	if _, err := m.Create(context.Background(), "coder"); err != nil {
		t.Fatal(err)
	}
	if len(h.creates)+len(h.acls) != 0 {
		t.Fatal("helper used in same-user mode (isolation off)")
	}
}

func TestHelperFailureRollsBack(t *testing.T) {
	h := &fakeHelper{failACLAt: 3}
	m, root, _ := helperMgr(t, h, false)
	if _, err := m.Create(context.Background(), "coder"); err == nil {
		t.Fatal("expected failure")
	}
	if len(h.deletes) != 1 || h.deletes[0] != "trellis-a-coder" {
		t.Fatalf("account not rolled back: %v", h.deletes)
	}
	if _, err := os.Stat(filepath.Join(root, "agents", "coder")); !os.IsNotExist(err) {
		t.Fatalf("home left behind: %v", err)
	}
	h2 := &fakeHelper{failCreate: errors.New("refused")}
	m2, _, _ := helperMgr(t, h2, false)
	if _, err := m2.Create(context.Background(), "coder"); err == nil {
		t.Fatal("expected refusal")
	}
}

func TestRemoveUsesHelper(t *testing.T) {
	h := &fakeHelper{}
	m, _, _ := helperMgr(t, h, false)
	ctx := context.Background()
	if _, err := m.Create(ctx, "coder"); err != nil {
		t.Fatal(err)
	}
	list, err := m.List(ctx)
	if err != nil || len(list) != 1 || list[0].Name != "coder" {
		t.Fatalf("list = %v %v", list, err)
	}
	if _, err := m.Remove(ctx, "coder", true); err != nil {
		t.Fatal(err)
	}
	if len(h.deletes) != 1 || h.deletes[0] != "trellis-a-coder" {
		t.Fatalf("deletes = %v", h.deletes)
	}
	if _, err := os.Stat(m.HomePath("coder")); !os.IsNotExist(err) {
		t.Fatal("home still there")
	}
	if _, err := m.Remove(ctx, "coder", false); err == nil {
		t.Fatal("second remove must say not found")
	}
}

func TestCredentialWithHelperIsEmpty(t *testing.T) {
	m, _, _ := helperMgr(t, &fakeHelper{}, false)
	if pw, err := m.Credential("coder"); err != nil || pw != "" {
		t.Fatalf("with the helper Credential must be empty and not an error (launch.as logs on itself): %q %v", pw, err)
	}
}
