package fleetd

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"trellis.dev/core/internal/ledger"
)

func readAll(t *testing.T, rg *replRig) []ledger.Event {
	t.Helper()
	evs, err := rg.led.Read(1, 0)
	if err != nil {
		t.Fatal(err)
	}
	return evs
}

func TestReplServerBrokenChainRefused(t *testing.T) {
	for name, tamper := range map[string]func(e *ledger.Event){
		"payload":   func(e *ledger.Event) { e.Payload = []byte(`{"n":99}`) },
		"prev_hash": func(e *ledger.Event) { e.PrevHash = ledger.GenesisHash("other") },
		"hash":      func(e *ledger.Event) { e.Kind = "assistant_msg" },
		"node_id":   func(e *ledger.Event) { e.NodeID = "node-evil" },
	} {
		t.Run(name, func(t *testing.T) {
			rg := newReplRig(t)
			rg.append(t, 4, ledger.SensitivityInternal, jsonPayload)
			evs := readAll(t, rg)
			tamper(&evs[2])
			acked, err := rg.srv.Accept("m1", 1, LedgerBatch{FromSeq: 1, Events: evs})
			if err != nil || acked != 2 {
				t.Fatalf("Accept = %d, %v; want the verified prefix 2", acked, err)
			}
			wantSeqs(t, rg.seqs(), 2)
			// The tampered event is refused again on resend; nothing past the break is accepted.
			acked, err = rg.srv.Accept("m1", 1, LedgerBatch{FromSeq: 3, Events: evs[2:]})
			if err != nil || acked != 2 {
				t.Fatalf("resend Accept = %d, %v; want 2", acked, err)
			}
			if s := rg.srv.Sync(); s[0].Refused != 2 || s[0].AckedSeq != 2 {
				t.Fatalf("Sync = %+v", s)
			}
		})
	}
}

func TestReplServerTamperedPushMakesNoProgress(t *testing.T) {
	rg := newReplRig(t)
	rg.append(t, 3, ledger.SensitivityInternal, jsonPayload)
	evs := readAll(t, rg)
	evs[0].PrevHash = evs[1].Hash
	if _, err := rg.srv.Accept("m1", 1, LedgerBatch{FromSeq: 1, Events: evs}); err != nil {
		t.Fatal(err)
	}
	if len(rg.seqs()) != 0 {
		t.Fatalf("broken genesis accepted: %v", rg.seqs())
	}
	// A genuine push from the minion then goes through from seq 1.
	if n, err := rg.rep.Push(context.Background()); err != nil || n != 3 {
		t.Fatalf("Push = %d, %v; want 3", n, err)
	}
}

func TestReplServerGapRefusedWithoutAck(t *testing.T) {
	rg := newReplRig(t)
	rg.append(t, 6, ledger.SensitivityInternal, jsonPayload)
	evs := readAll(t, rg)
	if _, err := rg.srv.Accept("m1", 1, LedgerBatch{FromSeq: 4, Events: evs[3:]}); !errors.Is(err, ErrLedgerGap) {
		t.Fatalf("gap Accept err = %v, want ErrLedgerGap", err)
	}
	if _, err := rg.srv.Accept("m1", 1, LedgerBatch{FromSeq: 1, Events: evs[2:]}); !errors.Is(err, ErrLedgerGap) {
		t.Fatalf("from_seq not matching events[0] err = %v, want ErrLedgerGap", err)
	}
	// Over the link: a minion whose cursor is past the overlord's head gets no ack (request times out).
	if err := rg.rep.setAcked(3); err != nil {
		t.Fatal(err)
	}
	if _, err := rg.rep.Push(context.Background()); err == nil {
		t.Fatal("gap push was acked")
	}
	if a, _ := rg.rep.Acked(); a != 3 || len(rg.seqs()) != 0 {
		t.Fatalf("acked %d, delivered %v after a gap", a, rg.seqs())
	}
	// Seeded with the head aux holds (overlord restart), the same push continues from 4.
	rg.srv.Seed("m1", 3, evs[2].Hash, evs[2].TS)
	if n, err := rg.rep.Push(context.Background()); err != nil || n != 3 {
		t.Fatalf("Push after Seed = %d, %v; want 3", n, err)
	}
}

func TestReplServerEpochRefused(t *testing.T) {
	rg := newReplRig(t)
	rg.append(t, 1, ledger.SensitivityInternal, jsonPayload)
	if _, err := rg.srv.Accept("m1", 2, LedgerBatch{FromSeq: 1, Events: readAll(t, rg)}); err == nil {
		t.Fatal("batch from another epoch accepted")
	}
	rg.epoch = 2 // the minion stamps a stale epoch over the link: refused, no ack
	if _, err := rg.rep.Push(context.Background()); err == nil || len(rg.seqs()) != 0 {
		t.Fatalf("stale epoch push: err %v, delivered %v", err, rg.seqs())
	}
}

func TestReplServerDeliverFailureNotAcked(t *testing.T) {
	rg := newReplRig(t)
	rg.append(t, 2, ledger.SensitivityInternal, jsonPayload)
	rg.srv.Deliver = func(string, []ledger.Event) error { return errors.New("aux down") }
	if _, err := rg.rep.Push(context.Background()); err == nil {
		t.Fatal("push acked while aux could not store it")
	}
	if a, _ := rg.rep.Acked(); a != 0 {
		t.Fatalf("acked = %d, want 0", a)
	}
}

func TestReplServerLagShown(t *testing.T) {
	rg := newReplRig(t)
	rg.append(t, 2, ledger.SensitivityInternal, jsonPayload)
	if n, err := rg.rep.Push(context.Background()); err != nil || n != 2 {
		t.Fatalf("Push = %d, %v", n, err)
	}
	if s := rg.srv.Sync(); len(s) != 1 || s[0].NodeID != "m1" || s[0].AckedSeq != 2 || s[0].LagS > 5 {
		t.Fatalf("Sync = %+v, want acked_seq 2 and lag near 0", s)
	}
	// The minion then stops pushing: the lag is taken at read time and grows.
	rg.srv.Now = func() time.Time { return time.Now().Add(90 * time.Second) }
	if s := rg.srv.Sync(); s[0].AckedSeq != 2 || s[0].LagS < 85 || s[0].LagS > 95 {
		t.Fatalf("Sync of a stalled minion = %+v, want lag about 90 s", s)
	}
}

// A sender is bound to the ledger node id of its first event (its fleet id is not the ledger's): it cannot
// switch to another node id later, and another sender cannot claim a bound node id.
func TestReplServerForgedNodeIDRefused(t *testing.T) {
	rg := newReplRig(t)
	rg.append(t, 1, ledger.SensitivityInternal, jsonPayload)
	if acked, err := rg.srv.Accept("m1", 1, LedgerBatch{FromSeq: 1, Events: readAll(t, rg)}); err != nil || acked != 1 {
		t.Fatalf("Accept = %d, %v", acked, err)
	}
	other, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "other-node")
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	for i := 0; i < 2; i++ {
		if _, err := other.Append(context.Background(), []ledger.Event{
			{Kind: "user_msg", Principal: "human:test", Sensitivity: ledger.SensitivityInternal, Payload: jsonPayload(i)},
		}); err != nil {
			t.Fatal(err)
		}
	}
	evs, err := other.Read(1, 0)
	if err != nil {
		t.Fatal(err)
	}
	if acked, err := rg.srv.Accept("m1", 1, LedgerBatch{FromSeq: 1, Events: evs}); err != nil || acked != 1 {
		t.Fatalf("switched Accept = %d, %v; want 1", acked, err)
	}
	if acked, err := rg.srv.Accept("m2", 1, LedgerBatch{FromSeq: 1, Events: readAll(t, rg)}); err == nil || acked != 0 {
		t.Fatalf("squatting Accept = %d, %v; want refused", acked, err)
	}
	var refused uint64
	for _, n := range rg.srv.Sync() {
		refused += n.Refused
	}
	if len(rg.seqs()) != 1 || refused != 1 {
		t.Fatalf("forged events delivered %v / %+v", rg.seqs(), rg.srv.Sync())
	}
}

// Only a secret event may arrive without its payload; a stripped internal payload breaks the batch.
func TestReplServerStrippedPayloadRefused(t *testing.T) {
	rg := newReplRig(t)
	rg.append(t, 3, ledger.SensitivityInternal, jsonPayload)
	evs := readAll(t, rg)
	evs[1].Payload = nil
	if acked, err := rg.srv.Accept("m1", 1, LedgerBatch{FromSeq: 1, Events: evs}); err != nil || acked != 1 {
		t.Fatalf("Accept = %d, %v; want the prefix 1", acked, err)
	}
	wantSeqs(t, rg.seqs(), 1)
}
