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

// TestReplKindsRegistered pins the contract the product path needs: Link.Request/Seal refuse a kind that is
// not in the shipped table, so replication cannot run until ledger.batch / ledger.ack (design section 4) are
// rows of core/internal/fleet/schema/kinds.json (schema/v1/fleet/kinds.json). It fails until they are.
func TestReplKindsRegistered(t *testing.T) {
	for _, k := range []string{KindLedgerBatch, KindLedgerAck} {
		if _, ok := fleet.DefaultKinds().Lookup(k); !ok {
			t.Errorf("fleet kind %s is not in the shipped kind table (wave-0 contract missing)", k)
		}
	}
}

// replKinds is the embedded kind table plus ledger.batch / ledger.ack, so the protocol logic below is
// tested on its own; TestReplKindsRegistered is the gate that the shipped table carries them.
func replKinds(t *testing.T) *fleet.Kinds {
	t.Helper()
	dir := filepath.Join("..", "fleet", "schema")
	raw, err := os.ReadFile(filepath.Join(dir, "kinds.json"))
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	rows := doc["kinds"].([]any)
	have := map[string]bool{}
	for _, r := range rows {
		have[r.(map[string]any)["kind"].(string)] = true
	}
	for _, r := range []map[string]any{
		{"kind": KindLedgerBatch, "subject": "trellis.v1.m.<id>.mem.ledger", "direction": "M2O", "origin": "C", "scope": "none", "payload": "test:object"},
		{"kind": KindLedgerAck, "subject": "_INBOX.<id>", "direction": "O2M", "origin": "C", "scope": "none", "payload": "test:object"},
	} {
		if !have[r["kind"].(string)] {
			rows = append(rows, r)
		}
	}
	doc["kinds"] = rows
	table, _ := json.Marshal(doc)
	k, err := fleet.LoadKinds(table, func(name string) ([]byte, error) {
		if name == "test:object" {
			return []byte(`{"type":"object"}`), nil
		}
		return os.ReadFile(filepath.Join(dir, name))
	})
	if err != nil {
		t.Fatal(err)
	}
	return k
}

type replRig struct {
	hub     *fleet.MemHub
	ov, mn  *fleet.Link
	led     *ledger.Writer
	ledPath string
	srv     *ReplServer
	rep     *Replicator
	sub     fleet.Subscription
	epoch   int64

	mu        sync.Mutex
	delivered []ledger.Event
}

func newReplRig(t *testing.T) *replRig {
	t.Helper()
	realmPub, realmKey, _ := ed25519.GenerateKey(rand.Reader)
	nodePub, nodeKey, _ := ed25519.GenerateKey(rand.Reader)
	rg := &replRig{hub: fleet.NewMemHub(), epoch: 1}
	kinds := replKinds(t)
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
	}}
	if err := rg.ov.OnKind(KindLedgerBatch, rg.srv.Handler(func() *fleet.Link { return rg.ov })); err != nil {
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
}

func (rg *replRig) cut() { _ = rg.sub.Unsubscribe() }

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
