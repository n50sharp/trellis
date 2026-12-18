// Tests for Writer.Reapply and Writer.ImportedOriginal (bk1d; docs/v1.3.2/bk0-backup-all-machines.md
// Evidence 13 and restore order step 7: a minion restored from an older backup takes back its own events).
package ledger_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/ledger"
)

const reNode = "n-reapply"

// restoredPair returns the live ledger (8 events) and a copy of it taken after event 5 (the restored backup).
// The sensitivity of event i+1 is sens(i). No event has an empty payload: an empty payload_ct reads back as
// NULL (modernc sqlite), which Verify already refuses for an Appended event too (not bk1d's to change).
func restoredPair(t *testing.T, sens func(i int) string) (live, restored *ledger.Writer) {
	t.Helper()
	dir := t.TempDir()
	livePath, backupPath := filepath.Join(dir, "live.db"), filepath.Join(dir, "backup.db")
	appendN := func(w *ledger.Writer, from, n int) {
		t.Helper()
		evs := make([]ledger.Event, n)
		for i := range evs {
			p := []byte(`{"n":` + string(rune('0'+from+i)) + `}`)
			evs[i] = ledger.Event{Kind: "user_msg", Principal: "human:test", Sensitivity: sens(from + i),
				AgentID: "a1", Payload: p}
		}
		if _, err := w.Append(context.Background(), evs); err != nil {
			t.Fatal(err)
		}
	}
	w, err := ledger.Open(livePath, reNode)
	if err != nil {
		t.Fatal(err)
	}
	appendN(w, 0, 5)
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(livePath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(backupPath, b, 0o600); err != nil {
		t.Fatal(err)
	}
	if live, err = ledger.Open(livePath, reNode); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = live.Close() })
	appendN(live, 5, 3)
	if restored, err = ledger.Open(backupPath, reNode); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = restored.Close() })
	return live, restored
}

func internalSens(int) string { return ledger.SensitivityInternal }

func sha(s string) string {
	sum := sha256.Sum256([]byte(s))
	return "sha256:" + hex.EncodeToString(sum[:])
}

// overWire returns events as they arrive from the overlord: JSON round trip (an empty payload becomes none).
func overWire(t *testing.T, evs []ledger.Event) []ledger.Event {
	t.Helper()
	raw, err := json.Marshal(evs)
	if err != nil {
		t.Fatal(err)
	}
	var out []ledger.Event
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func readFrom(t *testing.T, w *ledger.Writer, from int64) []ledger.Event {
	t.Helper()
	evs, err := w.Read(from, 0)
	if err != nil {
		t.Fatal(err)
	}
	return evs
}

// The restored ledger takes back seq 6..8 exactly as the live ledger wrote them: seq, event_id, ts, prev_hash,
// hash and payload kept; Head, Read and Verify show them; the next Append continues the chain from seq 8.
func TestReapplyKeepsSeqHashAndTS(t *testing.T) {
	live, restored := restoredPair(t, internalSens)
	want := readFrom(t, live, 1)
	if err := restored.Reapply(context.Background(), overWire(t, want[5:])); err != nil {
		t.Fatalf("Reapply 6..8: %v", err)
	}
	if seq, hash := restored.Head(); seq != 8 || hash != want[7].Hash {
		t.Fatalf("Head = %d %s, want 8 %s", seq, hash, want[7].Hash)
	}
	got := readFrom(t, restored, 1)
	if len(got) != 8 {
		t.Fatalf("Read: %d events, want 8", len(got))
	}
	for i := range want {
		g, w := got[i], want[i]
		if g.Seq != w.Seq || g.EventID != w.EventID || g.TS != w.TS || g.PrevHash != w.PrevHash || g.Hash != w.Hash ||
			g.PayloadHash != w.PayloadHash || string(g.Payload) != string(w.Payload) || g.AgentID != w.AgentID {
			t.Fatalf("seq %d after re-apply = %+v, want %+v", w.Seq, g, w)
		}
	}
	if err := restored.Verify(1); err != nil {
		t.Fatalf("Verify after re-apply: %v", err)
	}
	// The audit index moved with the head: a query sees the re-applied events.
	q, err := restored.Query(context.Background(), ledger.QueryFilter{AfterSeq: 5})
	if err != nil || len(q.Events) != 3 || q.Events[2].Hash != want[7].Hash {
		t.Fatalf("Query after re-apply = %+v, %v", q, err)
	}
	recs, err := restored.Append(context.Background(), []ledger.Event{{Kind: "user_msg", Principal: "human:test",
		Sensitivity: ledger.SensitivityInternal, Payload: []byte(`{"n":9}`)}})
	if err != nil || recs[0].Seq != 9 || recs[0].PrevHash != want[7].Hash {
		t.Fatalf("Append after re-apply = %+v, %v; want seq 9 after hash %s", recs, err, want[7].Hash)
	}
	if err := restored.Verify(1); err != nil {
		t.Fatalf("Verify after the next append: %v", err)
	}
	// Re-applying from an empty ledger works the same (a restore with no ledger at all).
	empty, err := ledger.Open(filepath.Join(t.TempDir(), "empty.db"), reNode)
	if err != nil {
		t.Fatal(err)
	}
	defer empty.Close()
	if err := empty.Reapply(context.Background(), overWire(t, want)); err != nil {
		t.Fatalf("Reapply 1..8 on an empty ledger: %v", err)
	}
	if seq, hash := empty.Head(); seq != 8 || hash != want[7].Hash || empty.Verify(1) != nil {
		t.Fatalf("empty ledger after re-apply: head %d %s, verify %v", seq, hash, empty.Verify(1))
	}
}

// A fetched event that was changed, skips a seq, does not follow the head, carries another node id, or is
// marked imported is refused: nothing of the batch is written and the head does not move.
func TestReapplyRefusesTamperedOrGapped(t *testing.T) {
	for name, tamper := range map[string]func(evs []ledger.Event) []ledger.Event{
		"payload": func(evs []ledger.Event) []ledger.Event { evs[1].Payload = []byte(`{"n":99}`); return evs },
		"payload+hash": func(evs []ledger.Event) []ledger.Event {
			evs[1].Payload = []byte(`{"n":99}`)
			evs[1].PayloadHash = sha(`{"n":99}`)
			return evs
		},
		"ts":             func(evs []ledger.Event) []ledger.Event { evs[2].TS = "2020-01-01T00:00:00Z"; return evs },
		"hash":           func(evs []ledger.Event) []ledger.Event { evs[0].Hash = evs[1].Hash; return evs },
		"kind":           func(evs []ledger.Event) []ledger.Event { evs[2].Kind = "assistant_msg"; return evs },
		"seq gap":        func(evs []ledger.Event) []ledger.Event { return evs[1:] },
		"seq order":      func(evs []ledger.Event) []ledger.Event { evs[1], evs[2] = evs[2], evs[1]; return evs },
		"prev_hash":      func(evs []ledger.Event) []ledger.Event { evs[0].PrevHash = ledger.GenesisHash("x"); return evs },
		"node_id":        func(evs []ledger.Event) []ledger.Event { evs[0].NodeID = "n-other"; return evs },
		"imported":       func(evs []ledger.Event) []ledger.Event { evs[0].Imported = 1; return evs },
		"already have 5": nil, // seq 5 again before 6..8
	} {
		t.Run(name, func(t *testing.T) {
			live, restored := restoredPair(t, internalSens)
			evs := overWire(t, readFrom(t, live, 6))
			if tamper == nil {
				evs = overWire(t, readFrom(t, live, 5))
			} else {
				evs = tamper(evs)
			}
			wantRefused(t, restored, evs)
		})
	}
}

// The restored ledger already wrote its own seq 6 (the core appended before the catch-up): the overlord's
// seq 7 does not follow it. Refused; the ledger's own seq 6 is not rewritten.
func TestReapplyRefusesAfterOwnWrite(t *testing.T) {
	live, restored := restoredPair(t, internalSens)
	if _, err := restored.Append(context.Background(), []ledger.Event{{Kind: "user_msg", Principal: "human:test",
		Sensitivity: ledger.SensitivityInternal, Payload: []byte(`{"n":"own"}`)}}); err != nil {
		t.Fatal(err)
	}
	wantRefused(t, restored, overWire(t, readFrom(t, live, 7)))
	wantRefused(t, restored, overWire(t, readFrom(t, live, 6)))
}

// OPEN 1 (card default): a secret event reaches the overlord without its payload. Its hash still checks (the
// hash covers payload_hash, not the payload), but a row without payload fails this ledger's own Verify
// ("both payload_ct and blob_ref are null"), so Reapply refuses it in plain words and writes nothing.
func TestReapplyRefusesSecretWithoutPayload(t *testing.T) {
	sens := func(i int) string {
		if i == 6 { // seq 7
			return ledger.SensitivitySecret
		}
		return ledger.SensitivityInternal
	}
	live, restored := restoredPair(t, sens)
	evs := overWire(t, readFrom(t, live, 6))
	evs[1].Payload = nil // what the overlord holds (fleetd.Withhold)
	err := wantRefused(t, restored, evs)
	if !strings.Contains(err.Error(), "secret") || !strings.Contains(err.Error(), "seq 7") {
		t.Fatalf("refusal does not say it is the secret seq 7: %v", err)
	}
	// With its payload (it never left the machine, so this only happens on a copy) it is taken.
	if err := restored.Reapply(context.Background(), overWire(t, readFrom(t, live, 6))); err != nil {
		t.Fatalf("Reapply with the secret payload: %v", err)
	}
}

func wantRefused(t *testing.T, w *ledger.Writer, evs []ledger.Event) error {
	t.Helper()
	seq, hash := w.Head()
	before := readFrom(t, w, 1)
	err := w.Reapply(context.Background(), evs)
	if err == nil {
		t.Fatalf("Reapply accepted %+v", evs)
	}
	if s, h := w.Head(); s != seq || h != hash {
		t.Fatalf("Head moved to %d %s after a refused re-apply (was %d %s)", s, h, seq, hash)
	}
	if after := readFrom(t, w, 1); len(after) != len(before) {
		t.Fatalf("refused re-apply wrote %d events", len(after)-len(before))
	}
	if err := w.Verify(1); err != nil {
		t.Fatalf("Verify after a refused re-apply: %v", err)
	}
	return err
}

// The overlord keeps a minion's events under the minion's fleet id with the ledger node id beside it;
// ImportedOriginal gives them back as the minion wrote them (its ledger node id, imported 0), so the
// minion's Reapply takes them.
func TestImportedOriginalGivesEventsBackAsWritten(t *testing.T) {
	live, restored := restoredPair(t, internalSens)
	ov, err := ledger.Open(filepath.Join(t.TempDir(), "ov.db"), "n-ov")
	if err != nil {
		t.Fatal(err)
	}
	defer ov.Close()
	all := readFrom(t, live, 1)
	if err := ov.Import(context.Background(), "fleet-m1", overWire(t, all)); err != nil {
		t.Fatal(err)
	}
	got, err := ov.ImportedOriginal("fleet-m1", 6, 100)
	if err != nil || len(got) != 3 {
		t.Fatalf("ImportedOriginal = %d events, %v; want 3", len(got), err)
	}
	for i, e := range got {
		if w := all[5+i]; e.NodeID != reNode || e.Imported != 0 || e.Seq != w.Seq || e.Hash != w.Hash {
			t.Fatalf("event %d = %+v, want node %s imported 0 like %+v", i, e, reNode, w)
		}
	}
	if other, err := ov.ImportedOriginal("fleet-m2", 1, 100); err != nil || len(other) != 0 {
		t.Fatalf("another origin sees %d events, %v", len(other), err)
	}
	if lim, _ := ov.ImportedOriginal("fleet-m1", 1, 2); len(lim) != 2 || lim[1].Seq != 2 {
		t.Fatalf("limit 2 = %+v", lim)
	}
	if err := restored.Reapply(context.Background(), overWire(t, got)); err != nil {
		t.Fatalf("Reapply of the overlord's copy: %v", err)
	}
	if seq, hash := restored.Head(); seq != 8 || hash != all[7].Hash {
		t.Fatalf("Head = %d %s", seq, hash)
	}
}
