package registry

import (
	"context"
	"database/sql"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

// sprint6DDL is the registry.db schema as the first release shipped it (no user_version).
const sprint6DDL = `
CREATE TABLE nodes (
  node_id          TEXT PRIMARY KEY,
  tailnet_node_key TEXT NOT NULL UNIQUE,
  node_pub         TEXT NOT NULL,
  host             TEXT NOT NULL,
  os               TEXT NOT NULL,
  state            TEXT NOT NULL CHECK (state IN ('active','revoked')),
  added_at         TEXT NOT NULL,
  last_seen        TEXT NOT NULL DEFAULT ''
);`

func TestMigrateSprint6(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	path := filepath.Join(dir, DBFile)
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	pa, pb := pubHex(t), pubHex(t)
	if _, err := db.Exec(sprint6DDL); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO nodes VALUES ('n_a','nodekey:a',?,'host-a','linux','active','2026-11-20T10:00:00Z','2026-11-21T10:00:00Z'),
		('n_b','nodekey:b',?,'host-b','windows','revoked','2026-11-20T11:00:00Z','')`, pa, pb); err != nil {
		t.Fatal(err)
	}
	db.Close()

	r := open(t, dir)
	a, err := r.GetByID(ctx, "n_a")
	if err != nil || a.State != StateActive || a.NodePub != pa || !reflect.DeepEqual(a.Scopes, DefaultScopes) || a.LastSeen.IsZero() {
		t.Fatalf("migrated a = %+v, %v", a, err)
	}
	if b, _ := r.GetByID(ctx, "n_b"); b.State != StateRevoked {
		t.Fatalf("migrated b = %+v", b)
	}
	if keys, _ := r.ActiveKeys(ctx, "n_a"); !reflect.DeepEqual(keys, []string{pa}) {
		t.Fatalf("migrated keys = %v", keys)
	}
	if rev, _ := r.KeyRevoked(ctx, pb); !rev {
		t.Fatal("revoked row's key must be revoked after migration")
	}
	// The new states are accepted by the rebuilt CHECK.
	if err := r.SetState(ctx, "n_a", StateQuarantined, "test"); err != nil {
		t.Fatal(err)
	}
	var v int
	if err := r.db.QueryRow(`PRAGMA user_version`).Scan(&v); err != nil || v != schemaVersion {
		t.Fatalf("user_version = %d, %v", v, err)
	}
	r.Close()
	r = open(t, dir) // reopening an up-to-date db is a no-op
	if a, _ := r.GetByID(ctx, "n_a"); a.State != StateQuarantined || a.StateReason != "test" {
		t.Fatalf("after reopen a = %+v", a)
	}
}

func TestJoinedStatesScopesHost(t *testing.T) {
	ctx := context.Background()
	r := open(t, t.TempDir())
	p := pubHex(t)
	n, err := r.AddJoined(ctx, JoinRow{NodeID: NewNodeID(), TailnetNodeKey: "nodekey:j", NodePub: p, Host: "h1", OS: "linux", State: StateQuarantined, StateReason: "invite_none"})
	if err != nil || n.State != StateQuarantined || !reflect.DeepEqual(n.Scopes, DefaultScopes) {
		t.Fatalf("AddJoined = %+v, %v", n, err)
	}
	var joinedAt string
	if _ = r.db.QueryRow(`SELECT joined_at FROM nodes WHERE node_id = ?`, n.NodeID).Scan(&joinedAt); joinedAt == "" {
		t.Fatal("joined_at not set")
	}
	if ok, _ := r.Active(ctx, "nodekey:j"); ok {
		t.Fatal("quarantined is not active")
	}
	if _, err := r.AddJoined(ctx, JoinRow{NodeID: NewNodeID(), TailnetNodeKey: "nodekey:j", NodePub: p, Host: "h1", OS: "linux", State: StateActive}); code(err) != errs.E_CONFLICT {
		t.Fatalf("duplicate tailnet key: %v", err)
	}
	if _, err := r.AddJoined(ctx, JoinRow{NodeID: NewNodeID(), TailnetNodeKey: "nodekey:x", NodePub: p, Host: "h1", OS: "linux", State: "bogus"}); code(err) != errs.E_BAD_REQUEST {
		t.Fatalf("bad state: %v", err)
	}
	if err := r.SetState(ctx, n.NodeID, StateActive, "approved by owner"); err != nil {
		t.Fatal(err)
	}
	if ok, _ := r.Active(ctx, "nodekey:j"); !ok {
		t.Fatal("approved row must be active")
	}
	if err := r.SetState(ctx, n.NodeID, "nope", ""); code(err) != errs.E_BAD_REQUEST {
		t.Fatalf("SetState bad: %v", err)
	}
	if err := r.SetScopes(ctx, n.NodeID, []string{"view", "pause_kill", "work"}); err != nil {
		t.Fatal(err)
	}
	if err := r.SetScopes(ctx, n.NodeID, []string{"root"}); code(err) != errs.E_BAD_REQUEST {
		t.Fatalf("bad scope: %v", err)
	}
	if err := r.SetScopes(ctx, "n_missing", []string{"view"}); code(err) != errs.E_NOT_FOUND {
		t.Fatalf("missing scope node: %v", err)
	}
	m, _ := r.Add(ctx, "nodekey:m", pubHex(t), "h1", "windows")
	d, err := r.AddJoined(ctx, JoinRow{NodeID: NewNodeID(), TailnetNodeKey: "nodekey:d", NodePub: pubHex(t), Host: "h1", OS: "linux", State: StateActive, DuplicateOf: m.NodeID})
	if err != nil || d.DuplicateOf != m.NodeID {
		t.Fatalf("dup = %+v, %v", d, err)
	}
	hs, err := r.ByHost(ctx, "h1")
	if err != nil || len(hs) != 3 || hs[0].NodeID != n.NodeID || !reflect.DeepEqual(hs[0].Scopes, []string{"view", "pause_kill", "work"}) || hs[0].StateReason != "approved by owner" {
		t.Fatalf("ByHost = %+v, %v", hs, err)
	}
	if hs, _ := r.ByHost(ctx, "nobody"); len(hs) != 0 {
		t.Fatalf("ByHost none = %+v", hs)
	}
}

func TestRotateKey(t *testing.T) {
	ctx := context.Background()
	r := open(t, t.TempDir())
	clock := time.Date(2026, 11, 22, 10, 0, 0, 0, time.UTC)
	r.Now = func() time.Time { return clock }
	old, nw := pubHex(t), pubHex(t)
	n, _ := r.Add(ctx, "nodekey:r", old, "h", "linux")
	if err := r.RotateKey(ctx, n.NodeID, nw, 10*time.Minute); err != nil {
		t.Fatal(err)
	}
	if got, _ := r.GetByID(ctx, n.NodeID); got.NodePub != nw {
		t.Fatalf("node pub after rotate = %s", got.NodePub)
	}
	if keys, _ := r.ActiveKeys(ctx, n.NodeID); !reflect.DeepEqual(keys, []string{nw, old}) {
		t.Fatalf("keys in grace = %v", keys)
	}
	clock = clock.Add(10*time.Minute + time.Second)
	if keys, _ := r.ActiveKeys(ctx, n.NodeID); !reflect.DeepEqual(keys, []string{nw}) {
		t.Fatalf("keys after grace = %v", keys)
	}
	if err := r.RotateKey(ctx, n.NodeID, "zz", time.Minute); code(err) != errs.E_BAD_REQUEST {
		t.Fatalf("bad key: %v", err)
	}
	if err := r.RotateKey(ctx, "n_missing", pubHex(t), time.Minute); code(err) != errs.E_NOT_FOUND {
		t.Fatalf("missing node: %v", err)
	}
	if rev, _ := r.KeyRevoked(ctx, old); rev {
		t.Fatal("active node's old key is not revoked")
	}
	_ = r.Revoke(ctx, n.NodeID)
	if rev, _ := r.KeyRevoked(ctx, old); !rev {
		t.Fatal("a revoked node's old key is revoked too")
	}
}

func TestInvites(t *testing.T) {
	ctx := context.Background()
	r := open(t, t.TempDir())
	clock := time.Date(2026, 11, 22, 10, 0, 0, 0, time.UTC)
	r.Now = func() time.Time { return clock }
	tok, err := r.MintInvite(ctx, 24*time.Hour)
	if err != nil || len(tok) != 43 {
		t.Fatalf("MintInvite = %q, %v", tok, err)
	}
	var stored int
	_ = r.db.QueryRow(`SELECT count(*) FROM invites WHERE token_hash = ?`, tok).Scan(&stored)
	if stored != 0 {
		t.Fatal("plain token must not be stored")
	}
	short, _ := r.MintInvite(ctx, time.Minute)
	if s, _ := r.ConsumeInvite(ctx, "nope", "n_1"); s != InviteUnknown {
		t.Fatalf("unknown = %s", s)
	}
	// Two joins race for one invite: exactly one gets valid.
	var wg sync.WaitGroup
	res := make([]string, 8)
	for i := range res {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			res[i], _ = r.ConsumeInvite(ctx, tok, NewNodeID())
		}(i)
	}
	wg.Wait()
	valid := 0
	for _, s := range res {
		switch s {
		case InviteValid:
			valid++
		case InviteUsed:
		default:
			t.Fatalf("race result %q", s)
		}
	}
	if valid != 1 {
		t.Fatalf("valid = %d, want 1 (%v)", valid, res)
	}
	clock = clock.Add(2 * time.Minute)
	if s, _ := r.ConsumeInvite(ctx, short, "n_2"); s != InviteExpired {
		t.Fatalf("expired = %s", s)
	}
}

func TestSeenNonce(t *testing.T) {
	ctx := context.Background()
	r := open(t, t.TempDir())
	clock := time.Date(2026, 11, 22, 10, 0, 0, 0, time.UTC)
	r.Now = func() time.Time { return clock }
	if seen, err := r.SeenNonce(ctx, "abc", 10*time.Minute); seen || err != nil {
		t.Fatalf("first = %v, %v", seen, err)
	}
	clock = clock.Add(9 * time.Minute)
	if seen, _ := r.SeenNonce(ctx, "abc", 10*time.Minute); !seen {
		t.Fatal("replay inside the window must be seen")
	}
	clock = clock.Add(11 * time.Minute)
	if seen, _ := r.SeenNonce(ctx, "abc", 10*time.Minute); seen {
		t.Fatal("a nonce older than the window is pruned")
	}
	var n int
	_ = r.db.QueryRow(`SELECT count(*) FROM join_nonces`).Scan(&n)
	if n != 1 {
		t.Fatalf("nonce rows = %d", n)
	}
}
