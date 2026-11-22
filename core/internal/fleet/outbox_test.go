package fleet

import (
	"context"
	"errors"
	"sync"
	"testing"

	"trellis.dev/core/internal/envelope"
)

func queueN(t *testing.T, l *Link, ob *Outbox, n int) []string {
	t.Helper()
	var ids []string
	for i := 0; i < n; i++ {
		seq, err := l.Queue(ob, "heartbeat", hbMap("m1"))
		if err != nil {
			t.Fatal(err)
		}
		if seq <= 0 {
			t.Fatalf("seq = %d", seq)
		}
	}
	rows, err := ob.db.Query(`SELECT msg_id FROM fleet_outbox ORDER BY seq`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		_ = rows.Scan(&id)
		ids = append(ids, id)
	}
	return ids
}

// Scenario 9: 50 queued offline, restart, drained in order exactly once.
func TestOutboxRestartDrainInOrderOnce(t *testing.T) {
	dir := t.TempDir()
	p := newPair(t, nil)
	ob, err := OpenOutbox(dir)
	if err != nil {
		t.Fatal(err)
	}
	ids := queueN(t, p.mn, ob, 50)
	if len(ids) != 50 {
		t.Fatalf("queued %d", len(ids))
	}
	_ = ob.Close()

	ob, err = OpenOutbox(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer ob.Close()
	if n, _ := ob.Depth(); n != 50 {
		t.Fatalf("depth after reopen = %d", n)
	}

	var got []string
	var lastSeq int64
	_ = p.ov.OnKind("heartbeat", func(env envelope.Envelope, m Msg) error {
		got = append(got, env.MsgID)
		if env.Seq <= lastSeq {
			t.Errorf("envelope seq %d after %d", env.Seq, lastSeq)
		}
		lastSeq = env.Seq
		return nil
	})
	_, _ = p.ov.Listen("trellis.v1.m.*.evt.>")
	n, err := p.mn.DrainOutbox(context.Background(), ob)
	if err != nil || n != 50 {
		t.Fatalf("Drain = %d, %v", n, err)
	}
	if n, err := p.mn.DrainOutbox(context.Background(), ob); err != nil || n != 0 {
		t.Fatalf("second Drain = %d, %v", n, err)
	}
	if len(got) != 50 {
		t.Fatalf("received %d, want 50", len(got))
	}
	for i := range ids {
		if got[i] != ids[i] {
			t.Fatalf("message %d = %s, want %s", i, got[i], ids[i])
		}
	}
	if r := p.ovRej.reasons(); len(r) != 0 {
		t.Errorf("rejections = %v", r)
	}
	if seq, err := p.mn.Queue(ob, "heartbeat", hbMap("m1")); err != nil || seq <= 50 {
		t.Errorf("seq after a full drain = %d, %v; must keep increasing", seq, err)
	}
}

func TestOutboxResumesAtFailure(t *testing.T) {
	dir := t.TempDir()
	p := newPair(t, nil)
	ob, err := OpenOutbox(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer ob.Close()
	ids := queueN(t, p.mn, ob, 50)

	var sent []string
	attempts := 0
	failAt := 20
	publish := func(e OutboxEntry) error {
		attempts++
		if attempts == failAt {
			return errors.New("no ack")
		}
		sent = append(sent, e.MsgID)
		return nil
	}
	n, err := ob.Drain(context.Background(), publish)
	if err == nil || n != 19 {
		t.Fatalf("first Drain = %d, %v; want 19 and an error", n, err)
	}
	if d, _ := ob.Depth(); d != 31 {
		t.Fatalf("depth after failure = %d, want 31", d)
	}
	_ = ob.Close()
	ob, err = OpenOutbox(dir) // resume after a restart too
	if err != nil {
		t.Fatal(err)
	}
	n, err = ob.Drain(context.Background(), publish)
	if err != nil || n != 31 {
		t.Fatalf("second Drain = %d, %v", n, err)
	}
	if len(sent) != 50 {
		t.Fatalf("sent %d, want 50", len(sent))
	}
	for i := range ids {
		if sent[i] != ids[i] {
			t.Fatalf("sent[%d] = %s, want %s (resume must restart at message 20)", i, sent[i], ids[i])
		}
	}
}

func TestOutboxConcurrentEnqueueDuringDrain(t *testing.T) {
	p := newPair(t, nil)
	ob, err := OpenOutbox(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer ob.Close()
	queueN(t, p.mn, ob, 25)

	var mu sync.Mutex
	var seqs []int64
	seen := map[string]bool{}
	publish := func(e OutboxEntry) error {
		mu.Lock()
		defer mu.Unlock()
		if seen[e.MsgID] {
			t.Errorf("msg %s published twice", e.MsgID)
		}
		seen[e.MsgID] = true
		seqs = append(seqs, e.Seq)
		return nil
	}
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 0; i < 75; i++ {
			if _, err := p.mn.Queue(ob, "heartbeat", hbMap("m1")); err != nil {
				t.Error(err)
				return
			}
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 20; i++ {
			if _, err := ob.Drain(context.Background(), publish); err != nil {
				t.Error(err)
				return
			}
		}
	}()
	wg.Wait()
	if _, err := ob.Drain(context.Background(), publish); err != nil {
		t.Fatal(err)
	}
	if len(seqs) != 100 {
		t.Fatalf("published %d, want 100", len(seqs))
	}
	for i := 1; i < len(seqs); i++ {
		if seqs[i] <= seqs[i-1] {
			t.Fatalf("out of order: seq %d after %d", seqs[i], seqs[i-1])
		}
	}
}

func TestOutboxRefusesUnsealedAndHonoursContext(t *testing.T) {
	ob, err := OpenOutbox(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer ob.Close()
	if _, err := ob.Enqueue("s", envelope.Envelope{MsgID: "x"}); err == nil {
		t.Error("Enqueue of an unsealed envelope must fail")
	}
	if _, err := ob.Enqueue("", envelope.Envelope{MsgID: "x", Sig: "s"}); err == nil {
		t.Error("Enqueue without a subject must fail")
	}
	if _, err := ob.Enqueue("s", envelope.Envelope{MsgID: "x", Sig: "s"}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if n, err := ob.Drain(ctx, func(OutboxEntry) error { return nil }); !errors.Is(err, context.Canceled) || n != 0 {
		t.Errorf("Drain with cancelled ctx = %d, %v", n, err)
	}
	if d, _ := ob.Depth(); d != 1 {
		t.Errorf("depth = %d", d)
	}
}
