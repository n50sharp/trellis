package fleetd

import (
	"context"
	"testing"
	"time"

	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/tailnet"
)

// e2e009 S4: a minion's ledger reaches the overlord through the real link, as imported events with the
// minion's own node_id, seq and hash; a reconnect makes no duplicates; a secret event keeps no payload.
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
		evs, _ := ov.led.ImportedEvents("n-trellis-m-a", 1, 1000)
		if len(evs) < n {
			return nil
		}
		return evs
	}
	waitFor(t, "events imported", func() bool { return len(imported(len(want))) >= len(want) })
	got := imported(len(want))
	for i, w := range want {
		g := got[i]
		if g.Seq != w.Seq || g.EventID != w.EventID || g.Hash != w.Hash || g.NodeID != "n-trellis-m-a" || g.Imported != 1 {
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
	if head, _, _, _ := ov.led.ImportedHead("n-trellis-m-a"); head != 4 {
		t.Fatalf("head %d", head)
	}
}
