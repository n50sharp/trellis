package realm

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
)

func testLedger(t *testing.T) *ledger.Writer {
	t.Helper()
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n_test")
	if err != nil {
		t.Fatalf("ledger open: %v", err)
	}
	t.Cleanup(func() { w.Close() })
	return w
}

// eventsOf returns the decoded payloads of every ledger event of kind.
func eventsOf(t *testing.T, w *ledger.Writer, kind string) []map[string]any {
	t.Helper()
	evs, err := w.Read(1, 1000)
	if err != nil {
		t.Fatalf("ledger read: %v", err)
	}
	var out []map[string]any
	for _, e := range evs {
		if e.Kind != kind {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal(e.Payload, &m); err != nil {
			t.Fatalf("decode %s payload: %v", kind, err)
		}
		out = append(out, m)
	}
	return out
}

func errCode(err error) string {
	var e *errs.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}

func TestRoleMissingIsNotFound(t *testing.T) {
	_, err := LoadRole(t.TempDir())
	if errCode(err) != errs.E_NOT_FOUND {
		t.Fatalf("LoadRole on empty state: got %v, want E_NOT_FOUND", err)
	}
}

func TestRoleCorruptIsInternal(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, Dir), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, Dir, RoleFile), []byte("emperor\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadRole(dir); errCode(err) != errs.E_INTERNAL {
		t.Fatalf("corrupt role: got %v, want E_INTERNAL", err)
	}
}

func TestRoleSetFirstThenExplicitChange(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	l := testLedger(t)

	if err := SetRole(ctx, dir, RoleOverlord, "owner:install", "install", false, l); err != nil {
		t.Fatalf("first SetRole: %v", err)
	}
	r, err := LoadRole(dir)
	if err != nil || r != RoleOverlord {
		t.Fatalf("LoadRole = %q, %v; want overlord", r, err)
	}

	// Same role again: no-op, no event.
	if err := SetRole(ctx, dir, RoleOverlord, "owner:install", "again", false, l); err != nil {
		t.Fatalf("same role: %v", err)
	}

	// A change without explicit is refused and leaves the role alone.
	err = SetRole(ctx, dir, RoleMinion, "owner:cli", "oops", false, l)
	if errCode(err) != errs.E_CONFLICT {
		t.Fatalf("implicit change: got %v, want E_CONFLICT", err)
	}
	if r, _ := LoadRole(dir); r != RoleOverlord {
		t.Fatalf("role changed by implicit set: %q", r)
	}

	if err := SetRole(ctx, dir, RoleMinion, "owner:cli", "role set", true, l); err != nil {
		t.Fatalf("explicit change: %v", err)
	}
	if r, _ := LoadRole(dir); r != RoleMinion {
		t.Fatalf("after explicit change role = %q", r)
	}

	evs := eventsOf(t, l, "role_change")
	if len(evs) != 2 {
		t.Fatalf("role_change events = %d, want 2: %v", len(evs), evs)
	}
	if evs[0]["from"] != "" || evs[0]["to"] != "overlord" || evs[0]["by"] != "owner:install" {
		t.Fatalf("first role_change = %v", evs[0])
	}
	if evs[1]["from"] != "overlord" || evs[1]["to"] != "minion" || evs[1]["by"] != "owner:cli" || evs[1]["reason"] != "role set" {
		t.Fatalf("second role_change = %v", evs[1])
	}
}

func TestRoleSetRejectsBadInput(t *testing.T) {
	ctx := context.Background()
	l := testLedger(t)
	if err := SetRole(ctx, t.TempDir(), Role("emperor"), "owner", "", true, l); errCode(err) != errs.E_BAD_REQUEST {
		t.Fatalf("bad role: got %v", err)
	}
	if err := SetRole(ctx, t.TempDir(), RoleMinion, "", "", true, l); errCode(err) != errs.E_BAD_REQUEST {
		t.Fatalf("empty by: got %v", err)
	}
}
