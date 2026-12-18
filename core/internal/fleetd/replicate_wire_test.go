package fleetd

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/tailnet"
)

// e2e009 S4: a minion's ledger reaches the overlord through the real link, as imported events stored under
// the minion's fleet id with its own seq and hash; a reconnect makes no duplicates; a secret event keeps no payload.
func TestMinionLedgerReplicatesToOverlord(t *testing.T) {
	fn := tailnet.NewFakeNet()
	ov, mn := fleetPair(t, fn, func(c *Config) { c.ReplEvery = 100 * time.Millisecond })
	app := func(kind, sens string, payload string) {
		t.Helper()
		if _, err := mn.led.Append(context.Background(), []ledger.Event{{Kind: kind, Principal: "core",
			Sensitivity: sens, Payload: []byte(payload)}}); err != nil {
			t.Fatal(err)
		}
	}
	app("pane_opened", ledger.SensitivityInternal, `{"n":1}`)
	app("pane_action", ledger.SensitivityInternal, `{"n":2}`)
	app("task_step", ledger.SensitivitySecret, `{"token":"s3cret"}`)
	want, _ := mn.led.Read(1, 0)
	imported := func(n int) []ledger.Event {
		evs, _ := ov.led.ImportedEvents(selfID(mn), 1, 1000)
		if len(evs) < n {
			return nil
		}
		return evs
	}
	waitFor(t, "events imported", func() bool { return len(imported(len(want))) >= len(want) })
	got := imported(len(want))
	for i, w := range want {
		g := got[i]
		if g.Seq != w.Seq || g.EventID != w.EventID || g.Hash != w.Hash || g.NodeID != selfID(mn) || g.Imported != 1 {
			t.Fatalf("event %d: got %+v want %+v", i, g, w)
		}
	}
	if sec := got[len(got)-1]; sec.Payload != nil || sec.PayloadHash == "" {
		t.Fatalf("secret event leaked its payload: %+v", sec)
	}
	// Reconnect: new events arrive, nothing is duplicated.
	app("task_done", ledger.SensitivityInternal, `{"n":4}`)
	waitFor(t, "fourth event", func() bool { return len(imported(4)) == 4 })
	if n := len(imported(1)); n != 4 {
		t.Fatalf("%d imported events, want 4", n)
	}
	if head, _, _, ln, _ := ov.led.ImportedHead(selfID(mn)); head != 4 || ln != "n-trellis-m-a" {
		t.Fatalf("head %d ledger node %q", head, ln)
	}
}

// e2e009 S4 on the real rig: trellisd serve opens every ledger with the default node id "n-local" (the
// boot unit passes no --node-id), so the overlord and both minions share it. Each minion's events still
// arrive, stored under its own fleet id.
func TestReplicationWithSharedDefaultLedgerNodeID(t *testing.T) {
	fn := tailnet.NewFakeNet()
	ledgerNodeID = func(string) string { return "n-local" }
	t.Cleanup(func() { ledgerNodeID = defaultLedgerNodeID })
	ov, mn := fleetPair(t, fn, func(c *Config) { c.ReplEvery = 100 * time.Millisecond })
	mn2 := addMinion(t, fn, ov, "trellis-m-b", "b", func(c *Config) { c.ReplEvery = 100 * time.Millisecond })
	for i, m := range []*side{mn, mn2} {
		if _, err := m.led.Append(context.Background(), []ledger.Event{{Kind: "pane_opened", Principal: "core",
			Sensitivity: ledger.SensitivityInternal, Payload: []byte(`{"pane_id":"p-1"}`)}}); err != nil {
			t.Fatal(err)
		}
		want, _ := m.led.Read(1, 0)
		waitFor(t, fmt.Sprintf("minion %d events imported", i), func() bool {
			evs, _ := ov.led.ImportedEvents(selfID(m), 1, 1000)
			return len(evs) == len(want)
		})
	}
	if selfID(mn) == selfID(mn2) {
		t.Fatalf("minions share fleet id %q", selfID(mn))
	}
}

// bk1d on the real link (docs/v1.3.2/bk0-backup-all-machines.md restore order step 7): the overlord holds a
// minion's 1..8; the minion is restored from a backup of its ledger.db taken at 5 and started again. When the
// link opens it fetches 6..8 back (ledger.fetch) before the Replicator pushes; its next event is seq 9 with
// prev_hash = the overlord's hash of 8, and the overlord's copy of the chain stays unbroken.
func TestMinionRestoredOlderCatchesUpOnLink(t *testing.T) {
	fn := tailnet.NewFakeNet()
	mod := func(c *Config) { c.ReplEvery = 100 * time.Millisecond }
	ov, mn := fleetPair(t, fn, mod)
	id, ctx := selfID(mn), context.Background()
	imported := func() []ledger.Event {
		evs, _ := ov.led.ImportedEvents(id, 1, 1000)
		return evs
	}
	app := func(n int) {
		t.Helper()
		for i := 0; i < n; i++ {
			if _, err := mn.led.Append(ctx, []ledger.Event{{Kind: "pane_action", Principal: "core",
				Sensitivity: ledger.SensitivityInternal, Payload: []byte(fmt.Sprintf(`{"n":%d}`, i))}}); err != nil {
				t.Fatal(err)
			}
		}
	}
	app(5)
	waitFor(t, "seq 1..5 on the overlord", func() bool { return len(imported()) == 5 })
	backup := filepath.Join(t.TempDir(), "ledger-backup.db")
	db, err := sql.Open("sqlite", mn.led.Path())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`VACUUM INTO '` + backup + `'`); err != nil { // a consistent copy of the open ledger.db
		t.Fatal(err)
	}
	_ = db.Close()
	app(3)
	waitFor(t, "seq 6..8 on the overlord", func() bool { return len(imported()) == 8 })
	ovHash8 := imported()[7].Hash

	mn.stop()
	path, node := mn.led.Path(), mn.led.NodeID()
	if err := mn.led.Close(); err != nil {
		t.Fatal(err)
	}
	copyFile(t, backup, path) // the restore
	w, err := ledger.Open(path, node)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	if seq, _ := w.Head(); seq != 5 {
		t.Fatalf("restored ledger head = %d, want 5", seq)
	}
	mn.led = w
	if err := mn.start(t, realm.RoleMinion, mod); err != nil {
		t.Fatal(err)
	}
	waitUp(t, mn)
	waitFor(t, "seq 6..8 taken back", func() bool { seq, _ := w.Head(); return seq == 8 })
	if _, hash := w.Head(); hash != ovHash8 {
		t.Fatalf("minion head hash after catch-up %s, want the overlord's %s", hash, ovHash8)
	}
	if err := w.Verify(1); err != nil {
		t.Fatalf("minion ledger after catch-up: %v", err)
	}
	app(1)
	if evs, _ := w.Read(9, 1); len(evs) != 1 || evs[0].PrevHash != ovHash8 {
		t.Fatalf("first new event %+v, want seq 9 after %s", evs, ovHash8)
	}
	waitFor(t, "seq 9 on the overlord", func() bool { return len(imported()) == 9 })
	evs := imported()
	for i := 1; i < len(evs); i++ {
		if evs[i].Seq != evs[i-1].Seq+1 || evs[i].PrevHash != evs[i-1].Hash {
			t.Fatalf("overlord chain breaks at seq %d", evs[i].Seq)
		}
	}
}
