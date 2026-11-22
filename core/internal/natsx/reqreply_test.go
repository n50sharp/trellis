package natsx

import (
	"testing"
	"time"

	"github.com/nats-io/nats.go"
)

// Scenario 7, second half: request-reply both ways and broadcast, between two clients.
func TestRequestReplyAndBroadcast(t *testing.T) {
	f := newFakeNet()
	s := startServer(t, t.TempDir(), f)
	f.register("nodekey:a", "nodeA", true)
	f.register("nodekey:b", "nodeB", true)
	ov, err := s.Connect()
	if err != nil {
		t.Fatal(err)
	}
	defer ov.Close()
	a, aerrs, err := connectNode(t, s, f, "nodekey:a", "nodeA", TagMinion)
	if err != nil {
		t.Fatal(err)
	}
	b, _, err := connectNode(t, s, f, "nodekey:b", "nodeB", TagPending)
	if err != nil {
		t.Fatal(err)
	}

	// Minion -> overlord request on its own req subject; the reply lands in _INBOX.nodeA.
	if _, err := ov.Subscribe("trellis.v1.m.*.req.>", func(m *nats.Msg) { _ = m.Respond(append([]byte("re:"), m.Data...)) }); err != nil {
		t.Fatal(err)
	}
	if err := ov.Flush(); err != nil {
		t.Fatal(err)
	}
	r, err := a.Request(ReqSubject("nodeA", "status"), []byte("ping"), 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if string(r.Data) != "re:ping" {
		t.Fatalf("reply %q", r.Data)
	}

	// Overlord -> minion request on the minion's cmd subject; the minion replies (response perm).
	if _, err := a.Subscribe(CmdSubject("nodeA", "live.lease"), func(m *nats.Msg) { _ = m.Respond([]byte("granted")) }); err != nil {
		t.Fatal(err)
	}
	if err := a.Flush(); err != nil {
		t.Fatal(err)
	}
	r, err = ov.Request(CmdSubject("nodeA", "live.lease"), []byte("lease?"), 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if string(r.Data) != "granted" {
		t.Fatalf("minion reply %q", r.Data)
	}

	// A minion cannot publish to an arbitrary inbox it was not asked to reply to.
	_ = a.Publish(InboxPrefix("nodeB")+".x", []byte("spoof"))
	wantViolation(t, aerrs, "publish to foreign inbox")

	// Broadcast reaches both nodes.
	sa, err := a.SubscribeSync(AllSubject(">"))
	if err != nil {
		t.Fatal(err)
	}
	sb, err := b.SubscribeSync(AllSubject(">"))
	if err != nil {
		t.Fatal(err)
	}
	ss, err := b.SubscribeSync(SysSubject("realm"))
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []interface{ Flush() error }{a, b} {
		if err := c.Flush(); err != nil {
			t.Fatal(err)
		}
	}
	if err := ov.Publish(AllSubject("policy.push"), []byte("p1")); err != nil {
		t.Fatal(err)
	}
	if err := ov.Publish(SysSubject("realm"), []byte("epoch 1")); err != nil {
		t.Fatal(err)
	}
	for name, sub := range map[string]*nats.Subscription{"a": sa, "b": sb, "b sys": ss} {
		if _, err := sub.NextMsg(2 * time.Second); err != nil {
			t.Fatalf("%s: broadcast not received: %v", name, err)
		}
	}
}
