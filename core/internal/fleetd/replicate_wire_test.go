package fleetd

import (
	"context"
	"fmt"
	"testing"
	"time"

	"trellis.dev/core/internal/ledger"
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
