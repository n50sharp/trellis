package fleet

import (
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/envelope"
)

type mapDedupe struct {
	mu   sync.Mutex
	seen map[string]bool
}

func (d *mapDedupe) Seen(id string) (bool, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.seen[id], nil
}
func (d *mapDedupe) Mark(id string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.seen[id] = true
	return nil
}

type rejLog struct {
	mu   sync.Mutex
	list []*Rejection
}

func (r *rejLog) add(x *Rejection) { r.mu.Lock(); r.list = append(r.list, x); r.mu.Unlock() }
func (r *rejLog) reasons() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []string
	for _, x := range r.list {
		out = append(out, x.Reason)
	}
	return out
}

type pair struct {
	hub          *MemHub
	ov, mn       *Link
	ovRej, mnRej *rejLog
	keys         testKeys
}

func newPair(t *testing.T, dedupe Deduper) *pair {
	t.Helper()
	k := newKeys(t)
	p := &pair{hub: NewMemHub(), keys: k, ovRej: &rejLog{}, mnRej: &rejLog{}}
	pins := func() envelope.Pins { return k.pins() }
	epoch := func() int64 { return 2 }
	var err error
	p.ov, err = NewLink(Config{Transport: p.hub.Client("overlord"), Sealer: KeySealer(k.realm), NodeID: "overlord",
		Realm: "r1", Epoch: epoch, Pins: pins, Rejector: p.ovRej.add, Dedupe: dedupe})
	if err != nil {
		t.Fatal(err)
	}
	p.mn, err = NewLink(Config{Transport: p.hub.Client("m1"), Sealer: KeySealer(k.node), NodeID: "m1",
		Realm: "r1", Epoch: epoch, Pins: pins, Rejector: p.mnRej.add, Dedupe: dedupe})
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func hbMap(node string) map[string]any {
	var m map[string]any
	_ = json.Unmarshal(heartbeatPayload(node), &m)
	return m
}

func TestLinkSendAndReceive(t *testing.T) {
	p := newPair(t, nil)
	var got []envelope.Envelope
	if err := p.ov.OnKind("heartbeat", func(env envelope.Envelope, m Msg) error {
		got = append(got, env)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := p.ov.Listen("trellis.v1.m.*.evt.>"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 3; i++ {
		if err := p.mn.Send("heartbeat", hbMap("m1")); err != nil {
			t.Fatal(err)
		}
	}
	if len(got) != 3 {
		t.Fatalf("received %d, want 3", len(got))
	}
	for i, env := range got {
		if env.Sender != "m1" || env.Seq != int64(i+1) || env.Origin != envelope.OriginCore || env.Sig == "" || env.Epoch != 2 {
			t.Errorf("env %d = %+v", i, env)
		}
	}
	if err := p.mn.Send("heartbeat", map[string]any{"node_id": "m1"}); err == nil {
		t.Error("Send with a payload that fails the schema must fail")
	}
	if err := p.mn.Send("task.assign", nil); err == nil {
		t.Error("Send of an unknown kind must fail")
	}
	if err := p.ov.OnKind("bogus", nil); err == nil {
		t.Error("OnKind of an unknown kind must fail")
	}
	if len(p.ovRej.reasons()) != 0 {
		t.Errorf("rejections = %v", p.ovRej.reasons())
	}
}

func TestLinkRequestReply(t *testing.T) {
	p := newPair(t, nil)
	_ = p.ov.OnKind("heartbeat", func(env envelope.Envelope, m Msg) error {
		return p.ov.Reply(env, m, "heartbeat.reply", map[string]any{
			"lease": map[string]any{"realm": "r1", "epoch": 2, "until": testNow.Add(90 * time.Second).Format(time.RFC3339)},
			"ts":    testNow.Format(time.RFC3339),
		})
	})
	if _, err := p.ov.Listen("trellis.v1.m.*.evt.heartbeat"); err != nil {
		t.Fatal(err)
	}
	rep, err := p.mn.Request("heartbeat", "m1", hbMap("m1"), time.Second)
	if err != nil {
		t.Fatalf("Request: %v", err)
	}
	if rep.Kind != "heartbeat.reply" || rep.Sender != "overlord" || rep.CorrID == "" {
		t.Fatalf("reply = %+v", rep)
	}
	if _, err := p.mn.Request("node.ping", "m9", map[string]any{"nonce": "x"}, 50*time.Millisecond); !errors.Is(err, ErrNoResponders) {
		t.Errorf("request with no responder: %v", err)
	}
	if err := p.ov.Reply(rep, Msg{}, "heartbeat.reply", nil); err == nil {
		t.Error("Reply without a reply subject must fail")
	}
}

func TestLinkRequestReplyWrongCorrID(t *testing.T) {
	p := newPair(t, nil)
	_ = p.ov.OnKind("heartbeat", func(env envelope.Envelope, m Msg) error {
		env.MsgID = "01AAAAAAAAAAAAAAAAAAAAAAAA"
		return p.ov.Reply(env, m, "heartbeat.reply", map[string]any{
			"lease": map[string]any{"realm": "r1", "epoch": 2, "until": "x"}, "ts": "x"})
	})
	_, _ = p.ov.Listen("trellis.v1.m.*.evt.heartbeat")
	_, err := p.mn.Request("heartbeat", "m1", hbMap("m1"), time.Second)
	var rej *Rejection
	if !errors.As(err, &rej) || rej.Reason != ReasonBadSchema {
		t.Fatalf("err = %v, want bad_schema rejection", err)
	}
	if r := p.mnRej.reasons(); len(r) != 1 || r[0] != ReasonBadSchema {
		t.Errorf("minion rejections = %v", r)
	}
}

func TestLinkBroadcast(t *testing.T) {
	p := newPair(t, nil)
	var kinds []string
	for _, k := range []string{"node.ping", "realm.announce"} {
		_ = p.mn.OnKind(k, func(env envelope.Envelope, m Msg) error {
			kinds = append(kinds, env.Kind+"@"+m.Subject)
			return nil
		})
	}
	_, _ = p.mn.Listen("trellis.v1.all.>")
	_, _ = p.mn.Listen("trellis.v1.sys.>")
	if err := p.ov.Broadcast("node.ping", map[string]any{"nonce": "n"}); err != nil {
		t.Fatal(err)
	}
	if err := p.ov.Broadcast("realm.announce", map[string]any{"realm_id": "r1", "epoch": 2, "node_key": "nodekey:abc", "ts": "t"}); err != nil {
		t.Fatal(err)
	}
	want := []string{"node.ping@trellis.v1.all.node.ping", "realm.announce@trellis.v1.sys.realm"}
	if len(kinds) != 2 || kinds[0] != want[0] || kinds[1] != want[1] {
		t.Fatalf("received %v, want %v", kinds, want)
	}
	if err := p.mn.Broadcast("heartbeat", hbMap("m1")); err == nil {
		t.Error("an M2O kind must not be broadcast")
	}
}

func TestLinkRejectsLoudly(t *testing.T) {
	p := newPair(t, nil)
	handled := 0
	_ = p.ov.OnKind("heartbeat", func(envelope.Envelope, Msg) error { handled++; return nil })
	_, _ = p.ov.Listen("trellis.v1.m.>")

	m1 := p.hub.Client("m1")
	m2 := p.hub.Client("m2")
	_ = m1.Publish("trellis.v1.m.m1.evt.heartbeat", sealRaw(t, hb("m1"), nil), "")                                                                       // unsigned
	_ = m1.Publish("trellis.v1.m.m1.evt.task", sealRaw(t, envelope.Envelope{Realm: "r1", Epoch: 2, Sender: "m1", Kind: "task.assign"}, p.keys.node), "") // unknown kind
	_ = m2.Publish("trellis.v1.m.m1.evt.heartbeat", sealRaw(t, hb("m1"), p.keys.node), "")                                                               // replay by another node
	old := hb("m1")
	old.Epoch = 1
	_ = m1.Publish("trellis.v1.m.m1.evt.heartbeat", sealRaw(t, old, p.keys.node), "") // stale epoch
	_ = m1.Publish("trellis.v1.m.m1.evt.heartbeat", sealRaw(t, hb("m1"), p.keys.node), "")

	want := []string{ReasonUnsigned, ReasonUnknownKind, ReasonImpostor, ReasonStaleEpoch}
	got := p.ovRej.reasons()
	if len(got) != len(want) {
		t.Fatalf("rejections = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("rejection %d = %s, want %s", i, got[i], want[i])
		}
	}
	if handled != 1 {
		t.Errorf("handled = %d, want 1", handled)
	}
	c := p.ov.Checker().Counters()
	for _, r := range want {
		if c[r] != 1 {
			t.Errorf("counter %s = %d, want 1", r, c[r])
		}
	}
	if p.hub.Nacks() != 0 {
		t.Errorf("refused messages must be acked, nacks = %d", p.hub.Nacks())
	}
}

func TestLinkDedupeAndNack(t *testing.T) {
	d := &mapDedupe{seen: map[string]bool{}}
	p := newPair(t, d)
	calls := 0
	fail := true
	_ = p.ov.OnKind("heartbeat", func(envelope.Envelope, Msg) error {
		calls++
		if fail {
			return errors.New("busy")
		}
		return nil
	})
	_, _ = p.ov.Listen("trellis.v1.m.*.evt.heartbeat")
	env, err := p.mn.Seal("heartbeat", hbMap("m1"), "")
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(env)
	tr := p.hub.Client("m1")
	_ = tr.Publish("trellis.v1.m.m1.evt.heartbeat", data, env.MsgID) // handler fails: nack, not marked
	fail = false
	_ = tr.Publish("trellis.v1.m.m1.evt.heartbeat", data, env.MsgID) // redelivery handled
	_ = tr.Publish("trellis.v1.m.m1.evt.heartbeat", data, env.MsgID) // duplicate: acked, skipped
	if calls != 2 {
		t.Errorf("handler calls = %d, want 2", calls)
	}
	if p.hub.Nacks() != 1 || p.hub.Acks() != 2 {
		t.Errorf("acks %d nacks %d, want 2/1", p.hub.Acks(), p.hub.Nacks())
	}
	if p.ov.Checker().Counters()[ReasonDuplicate] != 1 {
		t.Errorf("duplicate counter = %v", p.ov.Checker().Counters())
	}
}

func TestNewLinkValidates(t *testing.T) {
	k := newKeys(t)
	hub := NewMemHub()
	ok := Config{Transport: hub.Client("m1"), Sealer: KeySealer(k.node), NodeID: "m1", Realm: "r1",
		Epoch: func() int64 { return 1 }, Pins: k.pins}
	if _, err := NewLink(ok); err != nil {
		t.Fatal(err)
	}
	for name, mut := range map[string]func(*Config){
		"no transport": func(c *Config) { c.Transport = nil },
		"no sealer":    func(c *Config) { c.Sealer = nil },
		"no epoch":     func(c *Config) { c.Epoch = nil },
		"no realm":     func(c *Config) { c.Realm = "" },
		"dotted id":    func(c *Config) { c.NodeID = "m.1" },
	} {
		c := ok
		mut(&c)
		if _, err := NewLink(c); err == nil {
			t.Errorf("%s: NewLink accepted", name)
		}
	}
}

func TestSubjectMatch(t *testing.T) {
	for _, tc := range []struct {
		p, s string
		want bool
	}{
		{"a.b.c", "a.b.c", true}, {"a.*.c", "a.x.c", true}, {"a.>", "a.b.c", true}, {"a.>", "a", false},
		{"a.*", "a.b.c", false}, {"a.b", "a.b.c", false}, {"a.b.c", "a.b", false},
	} {
		if got := SubjectMatch(tc.p, tc.s); got != tc.want {
			t.Errorf("SubjectMatch(%q,%q) = %v", tc.p, tc.s, got)
		}
	}
}
