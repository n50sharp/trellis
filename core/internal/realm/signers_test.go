package realm

import (
	"context"
	"testing"
	"time"

	"trellis.dev/core/internal/ledger"
)

func TestTwoSignersSameEpochGoesReadOnlyOnce(t *testing.T) {
	ctx := context.Background()
	l := testLedger(t)
	d := NewTwoSigners("r_TEST", 0)
	t0 := time.Unix(1_800_000_000, 0)

	if ev := d.Record("nodekey:a", 1, t0); ev != nil || d.ReadOnly() {
		t.Fatal("one signer must not trigger")
	}
	if ev := d.Record("nodekey:a", 1, t0.Add(time.Second)); ev != nil || d.ReadOnly() {
		t.Fatal("same signer again must not trigger")
	}
	// An older-epoch signer is a stale clone, not a conflict.
	if ev := d.Record("nodekey:old", 0, t0.Add(2*time.Second)); ev != nil || d.ReadOnly() {
		t.Fatal("lower epoch signer must not trigger")
	}
	ev := d.Record("nodekey:b", 1, t0.Add(3*time.Second))
	if ev == nil || !d.ReadOnly() {
		t.Fatal("two signers on the same epoch must go read-only and return an event")
	}
	if ev2 := d.Record("nodekey:b", 1, t0.Add(4*time.Second)); ev2 != nil || !d.ReadOnly() {
		t.Fatal("event must be returned once")
	}
	if _, err := l.Append(ctx, []ledger.Event{*ev}); err != nil {
		t.Fatal(err)
	}
	evs := eventsOf(t, l, "realm_conflict")
	if len(evs) != 1 || evs[0]["what"] != "two_signers" || evs[0]["realm_id"] != "r_TEST" || evs[0]["epoch"].(float64) != 1 {
		t.Fatalf("event = %v", evs)
	}
	if evs[0]["other_node"] != "nodekey:b" {
		t.Fatalf("other_node = %v", evs[0]["other_node"])
	}
	if d, _ := evs[0]["detail"].(string); d != "signers nodekey:a,nodekey:b" {
		t.Fatalf("detail = %q, want both nodes", d)
	}
	nodes := d.Signers()
	if len(nodes) != 2 || nodes[0] != "nodekey:a" || nodes[1] != "nodekey:b" {
		t.Fatalf("Signers() = %v", nodes)
	}
}

func TestTwoSignersHigherEpochClearsReadOnly(t *testing.T) {
	d := NewTwoSigners("r_TEST", time.Minute)
	t0 := time.Unix(1_800_000_000, 0)
	d.Record("a", 2, t0)
	if d.Record("b", 2, t0) == nil || !d.ReadOnly() {
		t.Fatal("want read-only")
	}
	// The owner promotes a: epoch 3 from one signer only.
	if ev := d.Record("a", 3, t0.Add(time.Second)); ev != nil || d.ReadOnly() {
		t.Fatal("a single signer on a higher epoch must clear read-only")
	}
	// A later conflict on the new epoch is reported again.
	if d.Record("b", 3, t0.Add(2*time.Second)) == nil || !d.ReadOnly() {
		t.Fatal("new conflict must be reported")
	}
}

func TestTwoSignersWindowSlides(t *testing.T) {
	d := NewTwoSigners("r_TEST", 0) // default 60 s
	t0 := time.Unix(1_800_000_000, 0)
	d.Record("a", 1, t0)
	// b signs the same epoch 61 s later: a's record has left the window.
	if ev := d.Record("b", 1, t0.Add(61*time.Second)); ev != nil || d.ReadOnly() {
		t.Fatal("record outside the 60 s window must not count")
	}
	if ev := d.Record("a", 1, t0.Add(100*time.Second)); ev == nil || !d.ReadOnly() {
		t.Fatal("both inside the window must trigger")
	}
	// Both age out: read-only clears on the next record.
	if ev := d.Record("a", 1, t0.Add(200*time.Second)); ev != nil || d.ReadOnly() {
		t.Fatal("after the window only one signer remains")
	}
}

// A stale, reordered message from a signer must not evict its record of the highest epoch: two signers on
// the same highest epoch keep the minion read-only (spec 006 scenario 6).
func TestTwoSignersStaleMessageKeepsReadOnly(t *testing.T) {
	d := NewTwoSigners("r_test", 0)
	t0 := time.Unix(1_700_000_000, 0)
	d.Record("a", 2, t0)
	if ev := d.Record("b", 2, t0.Add(time.Second)); ev == nil || !d.ReadOnly() {
		t.Fatalf("two signers on epoch 2: ev=%v readOnly=%v", ev, d.ReadOnly())
	}
	if ev := d.Record("a", 1, t0.Add(2*time.Second)); ev != nil || !d.ReadOnly() {
		t.Fatalf("stale epoch-1 message from a un-fenced the minion: ev=%v readOnly=%v", ev, d.ReadOnly())
	}
	if ev := d.Record("b", 1, t0.Add(3*time.Second)); ev != nil || !d.ReadOnly() {
		t.Fatalf("stale epoch-1 message from b un-fenced the minion: ev=%v readOnly=%v", ev, d.ReadOnly())
	}
	if got := d.Signers(); len(got) != 2 || got[0] != "a" || got[1] != "b" {
		t.Fatalf("signers = %v, want [a b]", got)
	}
	// A single signer on a higher epoch (after realm promote) clears read-only.
	if ev := d.Record("c", 3, t0.Add(90*time.Second)); ev != nil || d.ReadOnly() {
		t.Fatalf("single signer on epoch 3 should clear read-only: ev=%v readOnly=%v", ev, d.ReadOnly())
	}
}
