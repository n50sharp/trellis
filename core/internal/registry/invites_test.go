package registry

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"
)

func TestInvitesLabelStateOrder(t *testing.T) {
	ctx := context.Background()
	r := open(t, t.TempDir())
	clock := time.Date(2026, 11, 25, 10, 0, 0, 0, time.UTC)
	r.Now = func() time.Time { return clock }
	tokA, err := r.MintInviteLabeled(ctx, time.Hour, "kitchen pc")
	if err != nil {
		t.Fatal(err)
	}
	clock = clock.Add(time.Minute)
	if _, err := r.MintInvite(ctx, 2*time.Hour); err != nil {
		t.Fatal(err)
	}
	list, _ := r.Invites(ctx)
	if len(list) != 2 || list[0].Label != "" || list[1].Label != "kitchen pc" || list[0].State != "valid" || list[1].State != "valid" {
		t.Fatalf("fresh list = %+v", list)
	}
	if res, _ := r.ConsumeInvite(ctx, tokA, "n_x"); res != InviteValid {
		t.Fatalf("consume = %q", res)
	}
	list, _ = r.Invites(ctx)
	if list[1].State != "used" || list[1].UsedBy != "n_x" {
		t.Fatalf("after consume = %+v", list)
	}
	clock = clock.Add(90 * time.Minute) // first ttl is gone, the unlabelled one (2h) still valid
	list, _ = r.Invites(ctx)
	if list[0].State != "valid" || list[1].State != "used" {
		t.Fatalf("after 90m = %+v", list)
	}
	clock = clock.Add(2 * time.Hour)
	if list, _ = r.Invites(ctx); list[0].State != "expired" {
		t.Fatalf("after ttl = %+v", list)
	}
}

// InviteState answers as ConsumeInvite would, and uses nothing up.
func TestInviteStateWritesNothing(t *testing.T) {
	ctx := context.Background()
	r := open(t, t.TempDir())
	clock := time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)
	r.Now = func() time.Time { return clock }
	tok, err := r.MintInvite(ctx, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	old, err := r.MintInvite(ctx, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	clock = clock.Add(time.Minute)
	check := func(token, want string) {
		t.Helper()
		if got, err := r.InviteState(ctx, token); err != nil || got != want {
			t.Fatalf("InviteState = %q %v, want %q", got, err, want)
		}
	}
	check(tok, InviteValid)
	check(tok, InviteValid)
	check(old, InviteExpired)
	check("", InviteUnknown)
	check("nobody", InviteUnknown)
	if got, _ := r.ConsumeInvite(ctx, tok, "n_x"); got != InviteValid {
		t.Fatalf("asking used the invite up: %q", got)
	}
	check(tok, InviteUsed)
	for token, want := range map[string]string{tok: InviteUsed, old: InviteExpired, "nobody": InviteUnknown} {
		if got, err := r.ConsumeInvite(ctx, token, "n_y"); err != nil || got != want {
			t.Fatalf("ConsumeInvite = %q %v, want %q", got, err, want)
		}
	}
}

func TestMigrateV2AddsInviteLabel(t *testing.T) {
	dir := t.TempDir()
	r := open(t, dir)
	r.Close()
	db, err := sql.Open("sqlite", filepath.Join(dir, DBFile))
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{`ALTER TABLE invites DROP COLUMN label`, `PRAGMA user_version = 2`,
		`INSERT INTO invites (token_hash, created_at, expires_at) VALUES ('h','2026-11-25T10:00:00Z','2099-01-01T00:00:00Z')`} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	db.Close()
	r = open(t, dir)
	list, err := r.Invites(context.Background())
	if err != nil || len(list) != 1 || list[0].Label != "" {
		t.Fatalf("after migrate = %+v, %v", list, err)
	}
}
