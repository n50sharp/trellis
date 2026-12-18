package fleetd

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/ledger"
)

// TestReplKindsRegistered pins the wave-0 contract: Link.Request/Seal refuse a kind that is not in the shipped
// table, so the rig below uses fleet.DefaultKinds() and these rows must stay in schema/v1/fleet/kinds.json.
func TestReplKindsRegistered(t *testing.T) {
	for _, k := range []string{KindLedgerBatch, KindLedgerAck, KindLedgerFetch, KindLedgerFetchReply} {
		if _, ok := fleet.DefaultKinds().Lookup(k); !ok {
			t.Errorf("fleet kind %s is not in the shipped kind table", k)
		}
	}
}

type replRig struct {
	hub     *fleet.MemHub
	ov, mn  *fleet.Link
	led     *ledger.Writer
	ledPath string
	srv     *ReplServer
	rep     *Replicator
	sub     fleet.Subscription
	fsub    fleet.Subscription
	epoch   int64

	mu        sync.Mutex
	delivered []ledger.Event // what the overlord stores of m1 (it answers ledger.fetch from it)
	fetchedBy []string       // the node each ledger.fetch was answered for
}

func newReplRig(t *testing.T) *replRig {
	t.Helper()
	realmPub, realmKey, _ := ed25519.GenerateKey(rand.Reader)
	nodePub, nodeKey, _ := ed25519.GenerateKey(rand.Reader)
	rg := &replRig{hub: fleet.NewMemHub(), epoch: 1}
	kinds := fleet.DefaultKinds()
	pins := func() envelope.Pins {
		return envelope.Pins{Realm: "realm-1", MinEpoch: 1,
			Senders: map[string]ed25519.PublicKey{"overlord": realmPub, "m1": nodePub}}
	}
	epoch := func() int64 { return rg.epoch }
	mk := func(id string, key ed25519.PrivateKey) *fleet.Link {
		l, err := fleet.NewLink(fleet.Config{Transport: rg.hub.Client(id), Sealer: fleet.KeySealer(key), NodeID: id,
			Realm: "realm-1", Epoch: epoch, Pins: pins, Kinds: kinds})
		if err != nil {
			t.Fatal(err)
		}
		return l
	}
	rg.ov, rg.mn = mk("overlord", realmKey), mk("m1", nodeKey)
	dir := t.TempDir()
	rg.ledPath = filepath.Join(dir, "ledger.db")
	led, err := ledger.Open(rg.ledPath, "m1") // the ledger node_id is the fleet sender id
	if err != nil {
		t.Fatal(err)
	}
	rg.led = led
	t.Cleanup(func() { _ = led.Close() })
	rg.srv = &ReplServer{Epoch: func() int64 { return 1 }, Deliver: func(node string, evs []ledger.Event) error {
		if node != "m1" {
			return fmt.Errorf("delivered for %q", node)
		}
		rg.mu.Lock()
		rg.delivered = append(rg.delivered, evs...)
		rg.mu.Unlock()
		return nil
	}, Fetch: func(node string, fromSeq int64, limit int) ([]ledger.Event, error) {
		rg.mu.Lock()
		defer rg.mu.Unlock()
		rg.fetchedBy = append(rg.fetchedBy, node)
		var out []ledger.Event
		for _, e := range rg.delivered {
			if node == "m1" && e.Seq >= fromSeq && len(out) < limit {
				out = append(out, e)
			}
		}
		return out, nil
	}}
	if err := rg.ov.OnKind(KindLedgerBatch, rg.srv.Handler(func() *fleet.Link { return rg.ov })); err != nil {
		t.Fatal(err)
	}
	if err := rg.ov.OnKind(KindLedgerFetch, rg.srv.FetchHandler(func() *fleet.Link { return rg.ov })); err != nil {
		t.Fatal(err)
	}
	rg.connect(t)
	rep, err := OpenReplicator(rg.ledPath, "m1", led, func() *fleet.Link { return rg.mn })
	if err != nil {
		t.Fatal(err)
	}
	rep.Timeout = 300 * time.Millisecond
	rg.rep = rep
	t.Cleanup(func() { _ = rep.Close() })
	return rg
}

func (rg *replRig) connect(t *testing.T) {
	t.Helper()
	sub, err := rg.ov.Listen("trellis.v1.m.*.mem.ledger")
	if err != nil {
		t.Fatal(err)
	}
	rg.sub = sub
	if rg.fsub, err = rg.ov.Listen("trellis.v1.m.*.req.ledger.fetch"); err != nil {
		t.Fatal(err)
	}
}

func (rg *replRig) cut() { _ = rg.sub.Unsubscribe(); _ = rg.fsub.Unsubscribe() }

func (rg *replRig) append(t *testing.T, n int, sensitivity string, payload func(i int) []byte) {
	t.Helper()
	evs := make([]ledger.Event, n)
	for i := range evs {
		evs[i] = ledger.Event{Kind: "user_msg", Principal: "human:test", Sensitivity: sensitivity, Payload: payload(i)}
	}
	if _, err := rg.led.Append(context.Background(), evs); err != nil {
		t.Fatal(err)
	}
}

func jsonPayload(i int) []byte { return []byte(fmt.Sprintf(`{"n":%d}`, i)) }

func (rg *replRig) seqs() []int64 {
	rg.mu.Lock()
	defer rg.mu.Unlock()
	out := make([]int64, len(rg.delivered))
	for i, e := range rg.delivered {
		out[i] = e.Seq
	}
	return out
}

func wantSeqs(t *testing.T, got []int64, n int) {
	t.Helper()
	if len(got) != n {
		t.Fatalf("delivered %d events %v, want %d", len(got), got, n)
	}
	for i, s := range got {
		if s != int64(i+1) {
			t.Fatalf("delivered seqs %v, want 1..%d once each", got, n)
		}
	}
}

func TestReplicatePushResumesAfterCutLink(t *testing.T) {
	rg := newReplRig(t)
	ctx := context.Background()
	rg.append(t, 5, ledger.SensitivityInternal, jsonPayload)
	if n, err := rg.rep.Push(ctx); err != nil || n != 5 {
		t.Fatalf("Push = %d, %v; want 5", n, err)
	}
	rg.cut()
	rg.append(t, 3, ledger.SensitivityInternal, jsonPayload)
	if _, err := rg.rep.Push(ctx); err == nil {
		t.Fatal("Push over a cut link succeeded")
	}
	if a, _ := rg.rep.Acked(); a != 5 {
		t.Fatalf("acked after outage = %d, want 5", a)
	}
	rg.connect(t)
	if n, err := rg.rep.Push(ctx); err != nil || n != 3 {
		t.Fatalf("Push after reconnect = %d, %v; want 3", n, err)
	}
	wantSeqs(t, rg.seqs(), 8)

	// The cursor is durable: a new replicator on the same ledger.db resumes at 8.
	_ = rg.rep.Close()
	rep, err := OpenReplicator(rg.ledPath, "m1", rg.led, func() *fleet.Link { return rg.mn })
	if err != nil {
		t.Fatal(err)
	}
	rg.rep = rep
	if a, _ := rep.Acked(); a != 8 {
		t.Fatalf("reopened cursor = %d, want 8", a)
	}
	// Replay from scratch (lost cursor): the overlord ignores the duplicates and acks its head.
	if err := rep.setAcked(0); err != nil {
		t.Fatal(err)
	}
	if n, err := rep.Push(ctx); err != nil || n != 8 {
		t.Fatalf("replay Push = %d, %v; want 8 acked", n, err)
	}
	wantSeqs(t, rg.seqs(), 8)
	if s := rg.srv.Sync(); len(s) != 1 || s[0].NodeID != "m1" || s[0].AckedSeq != 8 {
		t.Fatalf("Sync = %+v", s)
	}
}

func TestReplicateRunRetriesWithBackoff(t *testing.T) {
	rg := newReplRig(t)
	rg.rep.Backoff = 20 * time.Millisecond
	rg.cut()
	rg.append(t, 2, ledger.SensitivityInternal, jsonPayload)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { rg.rep.Run(ctx, time.Hour, nil); close(done) }()
	time.Sleep(50 * time.Millisecond)
	rg.connect(t)
	deadline := time.Now().Add(2 * time.Second)
	for a, _ := rg.rep.Acked(); a != 2; a, _ = rg.rep.Acked() {
		if time.Now().After(deadline) {
			t.Fatalf("acked = %d after reconnect, want 2", a)
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	<-done
	wantSeqs(t, rg.seqs(), 2)
}

func TestReplicateSecretPayloadNeverInBatch(t *testing.T) {
	rg := newReplRig(t)
	secret := []byte(`{"token":"TOPSECRET-4242"}`)
	var raw [][]byte
	var mu sync.Mutex
	if _, err := rg.hub.Client("tap").Subscribe("trellis.v1.m.*.mem.ledger", func(m fleet.Msg) error {
		mu.Lock()
		raw = append(raw, append([]byte(nil), m.Data...))
		mu.Unlock()
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	rg.append(t, 1, ledger.SensitivityInternal, jsonPayload)
	rg.append(t, 1, ledger.SensitivitySecret, func(int) []byte { return secret })
	if n, err := rg.rep.Push(context.Background()); err != nil || n != 2 {
		t.Fatalf("Push = %d, %v; want 2", n, err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(raw) == 0 {
		t.Fatal("no batch seen on the wire")
	}
	for _, b := range raw {
		if bytes.Contains(b, []byte("TOPSECRET")) || bytes.Contains(b, []byte(base64.StdEncoding.EncodeToString(secret))) ||
			strings.Contains(string(b), base64.StdEncoding.EncodeToString(secret)[:16]) {
			t.Fatalf("secret payload left the node: %s", b)
		}
	}
	got := rg.delivered[1]
	if got.Payload != nil || got.PayloadHash != sha256Hex(secret) || got.Sensitivity != ledger.SensitivitySecret {
		t.Fatalf("withheld event = %+v, want header and payload_hash only", got)
	}
	if rg.delivered[0].Payload == nil {
		t.Fatal("internal payload was withheld")
	}
}

func TestReplicateBatchLimits(t *testing.T) {
	rg := newReplRig(t)
	rg.append(t, 300, ledger.SensitivityPublic, jsonPayload)
	b, err := rg.rep.nextBatch(0)
	if err != nil || len(b.Events) != MaxBatchEvents || b.FromSeq != 1 {
		t.Fatalf("batch = %d events from %d, %v; want %d from 1", len(b.Events), b.FromSeq, err, MaxBatchEvents)
	}
	big := func(i int) []byte { return []byte(fmt.Sprintf(`{"n":%d,"pad":"%s"}`, i, strings.Repeat("x", 300<<10))) }
	rg.append(t, 6, ledger.SensitivityPublic, big)
	b, err = rg.rep.nextBatch(300)
	if err != nil || len(b.Events) == 0 || len(b.Events) >= 6 {
		t.Fatalf("big batch = %d events, %v; want fewer than 6", len(b.Events), err)
	}
	if raw, _ := json.Marshal(b.Events); len(raw) > MaxBatchBytes+len(b.Events)+2 {
		t.Fatalf("batch is %d bytes, over %d", len(raw), MaxBatchBytes)
	}
	if n, err := rg.rep.Push(context.Background()); err != nil || n != 306 {
		t.Fatalf("Push = %d, %v; want 306", n, err)
	}
	wantSeqs(t, rg.seqs(), 306)
}

// restartOverlord drops the overlord's in-memory heads; on its next batch it reseeds m1's head from what its
// store holds (rg.delivered), as serveReplication does from ledger.Writer.ImportedHead after a restart.
func (rg *replRig) restartOverlord() {
	rg.srv.mu.Lock()
	defer rg.srv.mu.Unlock()
	rg.srv.heads = nil
	rg.srv.Head = func(node string) (int64, string, string, string) {
		rg.mu.Lock()
		defer rg.mu.Unlock()
		if node != "m1" || len(rg.delivered) == 0 {
			return 0, "", "", ""
		}
		e := rg.delivered[len(rg.delivered)-1]
		return e.Seq, e.Hash, e.TS, e.NodeID
	}
}

// wantUnbrokenChain checks every delivered event follows the one before it (seq and prev_hash).
func wantUnbrokenChain(t *testing.T, evs []ledger.Event) {
	t.Helper()
	for i := 1; i < len(evs); i++ {
		if evs[i].Seq != evs[i-1].Seq+1 || evs[i].PrevHash != evs[i-1].Hash {
			t.Fatalf("chain breaks at delivered[%d] (seq %d): prev_hash %s, seq %d hash %s",
				i, evs[i].Seq, evs[i].PrevHash, evs[i-1].Seq, evs[i-1].Hash)
		}
	}
}

// T2a (docs/v1.3.2/bk0-backup-all-machines.md Evidence 13, restore order step 7): the overlord is restored
// from an older backup, so its stored head for m1 (5) is behind the minion's cursor (8). The overlord answers
// the gap with its real head, the minion rewinds its cursor and resends, and sync resumes.
func TestReplicateResumesAfterOverlordRestoredOlder(t *testing.T) {
	rg := newReplRig(t)
	ctx := context.Background()
	rg.append(t, 8, ledger.SensitivityInternal, jsonPayload)
	if n, err := rg.rep.Push(ctx); err != nil || n != 8 {
		t.Fatalf("Push = %d, %v; want 8", n, err)
	}
	rg.mu.Lock()
	rg.delivered = rg.delivered[:5] // the restored overlord store has m1 up to seq 5
	rg.mu.Unlock()
	rg.restartOverlord()
	rg.append(t, 2, ledger.SensitivityInternal, jsonPayload)
	if n, err := rg.rep.Push(ctx); err != nil || n != 5 {
		t.Fatalf("Push after overlord restore = %d, %v; want 5 (seq 6..10 resent)", n, err)
	}
	wantSeqs(t, rg.seqs(), 10)
	rg.mu.Lock()
	wantUnbrokenChain(t, rg.delivered)
	rg.mu.Unlock()
	if a, _ := rg.rep.Acked(); a != 10 {
		t.Fatalf("acked = %d, want 10", a)
	}
}

// T2b (same evidence, restore step 7, minion half): the minion is restored from a backup taken at seq 5 while
// the overlord already holds 1..8. At session start (CatchUp, before the Replicator pushes and before anything
// new is written) it fetches its own events 6..8 back and re-applies them, so its next event is seq 9 after the
// overlord's hash of 8 and reaches the overlord with an unbroken chain.
func TestReplicateMinionRestoredOlderContinuesChain(t *testing.T) {
	rg := restoredMinion(t, ledger.SensitivityInternal)
	ctx := context.Background()
	if n, err := rg.rep.CatchUp(ctx); err != nil || n != 3 {
		t.Fatalf("CatchUp after minion restore = %d, %v; want 3 (seq 6..8 taken back)", n, err)
	}
	rg.mu.Lock()
	ovHash8 := rg.delivered[7].Hash
	rg.mu.Unlock()
	if seq, hash := rg.led.Head(); seq != 8 || hash != ovHash8 {
		t.Fatalf("minion head after catch-up = %d %s, want 8 %s (the overlord's)", seq, hash, ovHash8)
	}
	if err := rg.led.Verify(1); err != nil {
		t.Fatalf("minion ledger after catch-up: %v", err)
	}
	if _, err := rg.rep.Push(ctx); err != nil { // nothing to resend: the cursor moved with the head
		t.Fatalf("Push after catch-up: %v", err)
	}
	rg.append(t, 1, ledger.SensitivityInternal, jsonPayload)
	if evs := readAll(t, rg); evs[8].Seq != 9 || evs[8].PrevHash != ovHash8 {
		t.Fatalf("first new event = seq %d prev %s, want seq 9 after %s", evs[8].Seq, evs[8].PrevHash, ovHash8)
	}
	if n, err := rg.rep.Push(ctx); err != nil || n != 1 {
		t.Fatalf("Push of the first new event after restore = %d, %v; want 1", n, err)
	}
	wantSeqs(t, rg.seqs(), 9)
	rg.mu.Lock()
	wantUnbrokenChain(t, rg.delivered)
	fetchedBy := rg.fetchedBy
	rg.mu.Unlock()
	if len(fetchedBy) == 0 || fetchedBy[0] != "m1" {
		t.Fatalf("overlord answered ledger.fetch for %v, want the asking minion m1", fetchedBy)
	}
	// A second session start finds nothing more to take back.
	if n, err := rg.rep.CatchUp(ctx); err != nil || n != 0 {
		t.Fatalf("second CatchUp = %d, %v; want 0", n, err)
	}
}

// restoredMinion: m1 pushes 1..5, is backed up, pushes 6..8 (seq 7 has sensitivity sens7), then is restored
// from the backup (ledger and cursor back at 5). The overlord holds 1..8.
func restoredMinion(t *testing.T, sens7 string) *replRig {
	t.Helper()
	rg := newReplRig(t)
	ctx := context.Background()
	rg.append(t, 5, ledger.SensitivityInternal, jsonPayload)
	if n, err := rg.rep.Push(ctx); err != nil || n != 5 {
		t.Fatalf("Push = %d, %v; want 5", n, err)
	}
	backup := filepath.Join(t.TempDir(), "ledger-backup.db")
	rg.reopenMinion(t, func() { copyFile(t, rg.ledPath, backup) }) // backup of ledger.db (cursor 5 inside)
	rg.append(t, 1, ledger.SensitivityInternal, jsonPayload)
	rg.append(t, 1, sens7, jsonPayload)
	rg.append(t, 1, ledger.SensitivityInternal, jsonPayload)
	if n, err := rg.rep.Push(ctx); err != nil || n != 3 {
		t.Fatalf("Push = %d, %v; want 3", n, err)
	}
	rg.reopenMinion(t, func() { copyFile(t, backup, rg.ledPath) }) // restore: ledger and cursor back at 5
	return rg
}

// wantCatchUpRefused checks CatchUp fails with words containing say and leaves the minion's ledger as it was.
func wantCatchUpRefused(t *testing.T, rg *replRig, say string) {
	t.Helper()
	seq, hash := rg.led.Head()
	n, err := rg.rep.CatchUp(context.Background())
	if err == nil || n != 0 || !strings.Contains(err.Error(), say) {
		t.Fatalf("CatchUp = %d, %v; want a refusal saying %q", n, err, say)
	}
	if s, h := rg.led.Head(); s != seq || h != hash {
		t.Fatalf("minion head moved to %d after a refused catch-up (was %d)", s, seq)
	}
	if err := rg.led.Verify(1); err != nil {
		t.Fatalf("minion ledger after a refused catch-up: %v", err)
	}
}

// OPEN 2 (card default): the restored minion wrote its own seq 6 before the link opened. Its chain and the
// overlord's copy differ from seq 6: refused in plain words, nothing rewritten.
func TestReplicateCatchUpRefusesAfterOwnWrite(t *testing.T) {
	rg := restoredMinion(t, ledger.SensitivityInternal)
	rg.append(t, 1, ledger.SensitivityInternal, jsonPayload)
	wantCatchUpRefused(t, rg, "already wrote")
}

// The overlord's copy of seq 7 was changed (payload, ts or hash): refused, nothing of 6..8 written.
func TestReplicateCatchUpRefusesTamperedCopy(t *testing.T) {
	for name, tamper := range map[string]func(e *ledger.Event){
		"payload": func(e *ledger.Event) { e.Payload = []byte(`{"n":99}`) },
		"ts":      func(e *ledger.Event) { e.TS = "2020-01-01T00:00:00Z" },
		"hash":    func(e *ledger.Event) { e.Hash = e.PrevHash },
	} {
		t.Run(name, func(t *testing.T) {
			rg := restoredMinion(t, ledger.SensitivityInternal)
			rg.mu.Lock()
			tamper(&rg.delivered[6])
			rg.mu.Unlock()
			wantCatchUpRefused(t, rg, "seq 7")
		})
	}
}

// OPEN 1 (card default): seq 7 is secret, so the overlord holds it without payload. Its hash still checks
// (the overlord accepted it), but this ledger's own check would fail on a row with no payload: refused in
// plain words, nothing written.
func TestReplicateCatchUpSecretWithoutPayloadRefused(t *testing.T) {
	rg := restoredMinion(t, ledger.SensitivitySecret)
	rg.mu.Lock()
	if e := rg.delivered[6]; e.Sensitivity != ledger.SensitivitySecret || e.Payload != nil {
		t.Fatalf("overlord copy of seq 7 = %+v, want secret without payload", e)
	}
	rg.mu.Unlock()
	wantCatchUpRefused(t, rg, "secret")
}

// reopenMinion closes the minion's ledger and cursor, runs between (a file copy) and opens both again.
func (rg *replRig) reopenMinion(t *testing.T, between func()) {
	t.Helper()
	_ = rg.rep.Close()
	_ = rg.led.Close()
	between()
	led, err := ledger.Open(rg.ledPath, "m1")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = led.Close() })
	rep, err := OpenReplicator(rg.ledPath, "m1", led, func() *fleet.Link { return rg.mn })
	if err != nil {
		t.Fatal(err)
	}
	rep.Timeout = rg.rep.Timeout
	t.Cleanup(func() { _ = rep.Close() })
	rg.led, rg.rep = led, rep
}

func copyFile(t *testing.T, from, to string) {
	t.Helper()
	for _, sfx := range []string{"-wal", "-shm"} {
		_ = os.Remove(to + sfx)
	}
	b, err := os.ReadFile(from)
	if err == nil {
		err = os.WriteFile(to, b, 0o600)
	}
	if err != nil {
		t.Fatal(err)
	}
}
