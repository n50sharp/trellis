package natsx

import (
	"net"
	"testing"
	"time"

	"github.com/nats-io/nats.go"
)

func TestInternalClientConnects(t *testing.T) {
	f := newFakeNet()
	s := startServer(t, t.TempDir(), f)
	nc, err := s.Connect()
	if err != nil {
		t.Fatal(err)
	}
	defer nc.Close()
	sub, err := nc.SubscribeSync("trellis.v1.m.x.evt.>")
	if err != nil {
		t.Fatal(err)
	}
	if err := nc.Publish("trellis.v1.m.x.evt.hello", []byte("hi")); err != nil {
		t.Fatal(err)
	}
	if _, err := sub.NextMsg(2 * time.Second); err != nil {
		t.Fatal(err)
	}
}

func TestAdmission(t *testing.T) {
	f := newFakeNet()
	s := startServer(t, t.TempDir(), f)
	f.register("nodekey:a", "nodeA", true)
	f.register("nodekey:p", "nodeP", true)
	f.register("nodekey:r", "nodeR", false)

	cases := []struct {
		name   string
		key    string
		tags   []string
		ok     bool
		reason string
	}{
		{"minion", "nodekey:a", []string{TagMinion}, true, ""},
		{"pending", "nodekey:p", []string{"tag:other", TagPending}, true, ""},
		{"unknown node", "nodekey:zz", []string{TagMinion}, false, RejectUnknown},
		{"revoked", "nodekey:r", []string{TagMinion}, false, RejectInactive},
		{"wrong tag", "nodekey:a", []string{"tag:trellis-overlord"}, false, RejectTag},
		{"no tag", "nodekey:a", nil, false, RejectTag},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			nc, _, err := connectNode(t, s, f, c.key, "", c.tags...)
			if c.ok {
				if err != nil {
					t.Fatalf("want admitted, got %v", err)
				}
				nc.Close()
				return
			}
			if err == nil {
				t.Fatal("want refused, got connected")
			}
			if !f.rejected(c.reason) {
				t.Fatalf("want reject reason %s, got %v (err %v)", c.reason, f.rejects, err)
			}
		})
	}
}

func TestDirectLoopbackAndBadTokenRefused(t *testing.T) {
	f := newFakeNet()
	s := startServer(t, t.TempDir(), f)
	inner := "nats://" + s.inner
	if _, err := nats.Connect(inner, nats.NoReconnect()); err == nil {
		t.Fatal("direct loopback connection admitted")
	}
	if !f.rejected(RejectNotSpliced) {
		t.Fatalf("want %s, got %v", RejectNotSpliced, f.rejects)
	}
	if _, err := nats.Connect(inner, nats.NoReconnect(), nats.Token("guess")); err == nil {
		t.Fatal("bad token admitted")
	}
	if !f.rejected(RejectBadToken) {
		t.Fatalf("want %s, got %v", RejectBadToken, f.rejects)
	}
	// The token client over the injected listener with a wrong token is refused too.
	f.register("nodekey:a", "nodeA", true)
	if _, err := nats.Connect("nats://"+s.Addr().String(), nats.NoReconnect(), nats.Token("guess"),
		nats.SetCustomDialer(dialer{f, ident{"nodekey:a", []string{TagMinion}}})); err == nil {
		t.Fatal("bad token over listener admitted")
	}
}

func TestNodeIsolation(t *testing.T) {
	f := newFakeNet()
	s := startServer(t, t.TempDir(), f)
	f.register("nodekey:a", "nodeA", true)
	f.register("nodekey:b", "nodeB", true)
	a, aerrs, err := connectNode(t, s, f, "nodekey:a", "nodeA", TagMinion)
	if err != nil {
		t.Fatal(err)
	}
	b, _, err := connectNode(t, s, f, "nodekey:b", "nodeB", TagMinion)
	if err != nil {
		t.Fatal(err)
	}
	ov, err := s.Connect()
	if err != nil {
		t.Fatal(err)
	}
	defer ov.Close()

	// A may not subscribe to B's commands.
	if _, err := a.SubscribeSync(CmdSubject("nodeB", ">")); err != nil {
		t.Fatal(err)
	}
	wantViolation(t, aerrs, "subscribe B cmd")

	// A may not publish B's events; the overlord never sees it.
	evt, err := ov.SubscribeSync("trellis.v1.m.*.evt.>")
	if err != nil {
		t.Fatal(err)
	}
	if err := ov.Flush(); err != nil {
		t.Fatal(err)
	}
	_ = a.Publish(EvtSubject("nodeB", "hello"), []byte("forged"))
	wantViolation(t, aerrs, "publish B evt")
	// A may not subscribe to B's inbox or to everything.
	_, _ = a.SubscribeSync(InboxPrefix("nodeB") + ".>")
	wantViolation(t, aerrs, "subscribe B inbox")
	_, _ = a.SubscribeSync(">")
	wantViolation(t, aerrs, "subscribe >")

	// B's own event arrives; A's own event arrives; nothing forged in between.
	if err := b.Publish(EvtSubject("nodeB", "hello"), []byte("b")); err != nil {
		t.Fatal(err)
	}
	if err := a.Publish(EvtSubject("nodeA", "hello"), []byte("a")); err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for i := 0; i < 2; i++ {
		m, err := evt.NextMsg(2 * time.Second)
		if err != nil {
			t.Fatalf("event %d: %v", i, err)
		}
		got[m.Subject] = string(m.Data)
	}
	if got[EvtSubject("nodeB", "hello")] != "b" || got[EvtSubject("nodeA", "hello")] != "a" {
		t.Fatalf("events %v", got)
	}
	if m, err := evt.NextMsg(200 * time.Millisecond); err == nil {
		t.Fatalf("unexpected event %s %q", m.Subject, m.Data)
	}
}

func TestShutdownClosesListener(t *testing.T) {
	f := newFakeNet()
	s := startServer(t, t.TempDir(), f)
	addr := s.Addr().String()
	s.Shutdown()
	if c, err := net.DialTimeout("tcp", addr, time.Second); err == nil {
		c.Close()
		t.Fatal("listener still open after Shutdown")
	}
}

// Sprint 8 live subjects (spec 008 O8b): a minion publishes its own frame and overlay subjects and
// subscribes its own watch, lease and input; nothing of another node, and never publishes input.
func TestLiveSubjectPermissions(t *testing.T) {
	f := newFakeNet()
	s := startServer(t, t.TempDir(), f)
	f.register("nodekey:a", "nodeA", true)
	a, aerrs, err := connectNode(t, s, f, "nodekey:a", "nodeA", TagMinion)
	if err != nil {
		t.Fatal(err)
	}
	ov, err := s.Connect()
	if err != nil {
		t.Fatal(err)
	}
	defer ov.Close()
	live, err := ov.SubscribeSync("trellis.v1.m.*.live.>")
	if err != nil {
		t.Fatal(err)
	}
	in, err := a.SubscribeSync("trellis.v1.m.nodeA.live.input")
	if err != nil {
		t.Fatal(err)
	}
	if err := a.Flush(); err != nil {
		t.Fatal(err)
	}
	if err := ov.Flush(); err != nil {
		t.Fatal(err)
	}
	for _, subj := range []string{"trellis.v1.m.nodeA.live.frame.p-1", "trellis.v1.m.nodeA.live.overlay.p-1"} {
		if err := a.Publish(subj, []byte("x")); err != nil {
			t.Fatal(err)
		}
		m, err := live.NextMsg(2 * time.Second)
		if err != nil || m.Subject != subj {
			t.Fatalf("%s: got %v, %v", subj, m, err)
		}
	}
	if err := ov.Publish("trellis.v1.m.nodeA.live.input", []byte("batch")); err != nil {
		t.Fatal(err)
	}
	if m, err := in.NextMsg(2 * time.Second); err != nil || string(m.Data) != "batch" {
		t.Fatalf("own live.input: %v, %v", m, err)
	}
	_ = a.Publish("trellis.v1.m.nodeA.live.input", []byte("forged"))
	wantViolation(t, aerrs, "publish own live.input")
	_ = a.Publish("trellis.v1.m.nodeB.live.frame.p-1", []byte("forged"))
	wantViolation(t, aerrs, "publish B live.frame")
	_, _ = a.SubscribeSync("trellis.v1.m.nodeB.live.watch")
	wantViolation(t, aerrs, "subscribe B live.watch")
}

// Sprint 9 subjects (spec 009 O9a): a minion publishes its own mem.ledger and task events and
// subscribes its own task commands and req.log.tail; never another node's.
func TestSprint9SubjectPermissions(t *testing.T) {
	f := newFakeNet()
	s := startServer(t, t.TempDir(), f)
	f.register("nodekey:a", "nodeA", true)
	a, aerrs, err := connectNode(t, s, f, "nodekey:a", "nodeA", TagMinion)
	if err != nil {
		t.Fatal(err)
	}
	ov, err := s.Connect()
	if err != nil {
		t.Fatal(err)
	}
	defer ov.Close()
	up, err := ov.SubscribeSync("trellis.v1.m.nodeA.>")
	if err != nil {
		t.Fatal(err)
	}
	cmd, err := a.SubscribeSync("trellis.v1.m.nodeA.cmd.task.assign")
	if err != nil {
		t.Fatal(err)
	}
	tail, err := a.SubscribeSync("trellis.v1.m.nodeA.req.log.tail")
	if err != nil {
		t.Fatal(err)
	}
	if err := a.Flush(); err != nil {
		t.Fatal(err)
	}
	if err := ov.Flush(); err != nil {
		t.Fatal(err)
	}
	for _, subj := range []string{"trellis.v1.m.nodeA.mem.ledger", "trellis.v1.m.nodeA.evt.task.claim"} {
		if err := a.Publish(subj, []byte("x")); err != nil {
			t.Fatal(err)
		}
		m, err := up.NextMsg(2 * time.Second)
		if err != nil || m.Subject != subj {
			t.Fatalf("%s: got %v, %v", subj, m, err)
		}
	}
	for subj, sub := range map[string]interface {
		NextMsg(time.Duration) (*nats.Msg, error)
	}{"trellis.v1.m.nodeA.cmd.task.assign": cmd, "trellis.v1.m.nodeA.req.log.tail": tail} {
		if err := ov.Publish(subj, []byte("o")); err != nil {
			t.Fatal(err)
		}
		if m, err := sub.NextMsg(2 * time.Second); err != nil || string(m.Data) != "o" {
			t.Fatalf("%s: %v, %v", subj, m, err)
		}
	}
	_ = a.Publish("trellis.v1.m.nodeB.mem.ledger", []byte("forged"))
	wantViolation(t, aerrs, "publish B mem.ledger")
	_, _ = a.SubscribeSync("trellis.v1.m.nodeB.req.log.tail")
	wantViolation(t, aerrs, "subscribe B req.log.tail")
}
