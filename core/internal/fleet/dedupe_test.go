package fleet

import (
	"encoding/json"
	"testing"
	"time"

	"trellis.dev/core/internal/envelope"
)

func TestDedupeRetentionAcrossReopen(t *testing.T) {
	dir := t.TempDir()
	clock := testNow
	now := func() time.Time { return clock }
	d, err := OpenDedupe(dir, now)
	if err != nil {
		t.Fatal(err)
	}
	if seen, _ := d.Seen("a"); seen {
		t.Fatal("fresh table reports a seen")
	}
	if err := d.Mark("a"); err != nil {
		t.Fatal(err)
	}
	if err := d.Mark("a"); err != nil {
		t.Fatal("second Mark must be a no-op")
	}
	clock = clock.Add(20 * time.Hour)
	_ = d.Mark("b")
	_ = d.Close()

	d, err = OpenDedupe(dir, now)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"a", "b"} {
		if seen, err := d.Seen(id); err != nil || !seen {
			t.Errorf("after reopen Seen(%s) = %v, %v", id, seen, err)
		}
	}
	_ = d.Close()

	clock = clock.Add(5 * time.Hour) // a is 25 h old, b is 5 h old
	d, err = OpenDedupe(dir, now)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if n, _ := d.Len(); n != 1 {
		t.Errorf("after prune on open Len = %d, want 1", n)
	}
	if seen, _ := d.Seen("a"); seen {
		t.Error("a must be pruned after 24 h")
	}
	if seen, _ := d.Seen("b"); !seen {
		t.Error("b must survive")
	}
	if err := d.Mark(""); err == nil {
		t.Error("Mark of an empty msg_id must fail")
	}
}

// A message redelivered after a restart of the receiver is acked and skipped.
func TestLinkDedupeSurvivesRestart(t *testing.T) {
	dir := t.TempDir()
	d, err := OpenDedupe(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	p := newPair(t, d)
	calls := 0
	_ = p.ov.OnKind("heartbeat", func(envelope.Envelope, Msg) error { calls++; return nil })
	env, err := p.mn.Seal("heartbeat", hbMap("m1"), "")
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(env)
	m := Msg{Subject: "trellis.v1.m.m1.evt.heartbeat", Data: data, MsgID: env.MsgID, From: "m1"}
	if err := p.ov.Deliver(m); err != nil {
		t.Fatal(err)
	}
	_ = d.Close()

	d2, err := OpenDedupe(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer d2.Close()
	p2, err := NewLink(Config{Transport: p.hub.Client("overlord"), Sealer: KeySealer(p.keys.realm), NodeID: "overlord",
		Realm: "r1", Epoch: func() int64 { return 2 }, Pins: p.keys.pins, Dedupe: d2})
	if err != nil {
		t.Fatal(err)
	}
	_ = p2.OnKind("heartbeat", func(envelope.Envelope, Msg) error { calls++; return nil })
	if err := p2.Deliver(m); err != nil {
		t.Fatal(err)
	}
	if calls != 1 {
		t.Errorf("handler calls = %d, want 1", calls)
	}
	if p2.Checker().Counters()[ReasonDuplicate] != 1 {
		t.Errorf("duplicate counter = %v", p2.Checker().Counters())
	}
}
