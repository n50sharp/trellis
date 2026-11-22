package fleet

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"trellis.dev/core/internal/envelope"
)

var testNow = time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC)

type testKeys struct {
	realmPub, nodePub, otherPub ed25519.PublicKey
	realm, node, other          ed25519.PrivateKey
}

func newKeys(t *testing.T) testKeys {
	t.Helper()
	var k testKeys
	var err error
	for _, p := range []struct {
		pub  *ed25519.PublicKey
		priv *ed25519.PrivateKey
	}{{&k.realmPub, &k.realm}, {&k.nodePub, &k.node}, {&k.otherPub, &k.other}} {
		if *p.pub, *p.priv, err = ed25519.GenerateKey(rand.Reader); err != nil {
			t.Fatal(err)
		}
	}
	return k
}

func (k testKeys) pins() envelope.Pins {
	return envelope.Pins{Realm: "r1", MinEpoch: 2, Senders: map[string]ed25519.PublicKey{
		"overlord": k.realmPub, "m1": k.nodePub,
	}}
}

func heartbeatPayload(node string) json.RawMessage {
	b, _ := json.Marshal(map[string]any{"node_id": node, "core_version": "0.6.0", "aux_version": "0.6.0",
		"restarts": 1, "probation": false, "uptime_s": 30, "ts": testNow.Format(time.RFC3339)})
	return b
}

func sealRaw(t *testing.T, e envelope.Envelope, key ed25519.PrivateKey) []byte {
	t.Helper()
	if e.V == 0 {
		e.V = 1
	}
	if e.MsgID == "" {
		id, err := envelope.NewULIDAt(testNow)
		if err != nil {
			t.Fatal(err)
		}
		e.MsgID = id
	}
	if e.TS == "" {
		e.TS = testNow.Format(time.RFC3339Nano)
	}
	if e.Origin == "" {
		e.Origin = envelope.OriginCore
	}
	if key != nil {
		var err error
		if e, err = envelope.Seal(e, key); err != nil {
			t.Fatal(err)
		}
	}
	b, err := json.Marshal(e)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func hb(sender string) envelope.Envelope {
	return envelope.Envelope{Realm: "r1", Epoch: 2, Sender: sender, Seq: 1, Kind: "heartbeat", Payload: heartbeatPayload(sender)}
}

func TestCheckAccepts(t *testing.T) {
	k := newKeys(t)
	c := NewChecker(nil, func() time.Time { return testNow })
	env, err := c.Check(sealRaw(t, hb("m1"), k.node), k.pins(), "m1")
	if err != nil {
		t.Fatalf("Check: %v", err)
	}
	if env.Kind != "heartbeat" || env.Sender != "m1" {
		t.Fatalf("env = %+v", env)
	}
	ping := envelope.Envelope{Realm: "r1", Epoch: 3, Sender: "overlord", Kind: "node.ping", Payload: json.RawMessage(`{"nonce":"n1"}`)}
	if _, err := c.Check(sealRaw(t, ping, k.realm), k.pins(), ""); err != nil {
		t.Fatalf("Check node.ping: %v", err)
	}
	if n := len(c.Counters()); n != 0 {
		t.Fatalf("counters after accept = %v", c.Counters())
	}
}

func TestCheckRefusals(t *testing.T) {
	k := newKeys(t)
	mut := func(f func(*envelope.Envelope)) envelope.Envelope {
		e := hb("m1")
		f(&e)
		return e
	}
	tampered := func() []byte {
		var m map[string]any
		_ = json.Unmarshal(sealRaw(t, hb("m1"), k.node), &m)
		m["seq"] = 99
		b, _ := json.Marshal(m)
		return b
	}()
	cases := []struct {
		name   string
		raw    []byte
		from   string
		reason string
	}{
		{"malformed", []byte(`{"v":1,`), "", ReasonBadSchema},
		{"unknown kind unsigned", sealRaw(t, mut(func(e *envelope.Envelope) { e.Kind = "task.assign" }), nil), "", ReasonUnknownKind},
		{"unknown kind signed", sealRaw(t, mut(func(e *envelope.Envelope) { e.Kind = "bogus" }), k.node), "", ReasonUnknownKind},
		{"unsigned", sealRaw(t, hb("m1"), nil), "", ReasonUnsigned},
		{"tampered", tampered, "", ReasonBadSignature},
		{"wrong key", sealRaw(t, hb("m1"), k.other), "", ReasonBadSignature},
		{"foreign realm", sealRaw(t, mut(func(e *envelope.Envelope) { e.Realm = "r2" }), k.node), "", ReasonForeignRealm},
		{"lower epoch", sealRaw(t, mut(func(e *envelope.Envelope) { e.Epoch = 1 }), k.node), "", ReasonStaleEpoch},
		{"expired ttl", sealRaw(t, mut(func(e *envelope.Envelope) {
			e.TTLS = 5
			e.TS = testNow.Add(-time.Minute).Format(time.RFC3339Nano)
		}), k.node), "", ReasonStaleEpoch},
		{"unpinned sender", sealRaw(t, hb("m9"), k.other), "", ReasonImpostor},
		{"aux origin on core kind", sealRaw(t, mut(func(e *envelope.Envelope) { e.Origin = envelope.OriginAux }), k.node), "", ReasonOriginMismatch},
		{"aux forwarded core kind", sealRaw(t, hb("m1"), k.node), FromAux, ReasonOriginMismatch},
		{"publisher is not signer", sealRaw(t, hb("m1"), k.node), "m2", ReasonImpostor},
		{"missing field", sealRaw(t, mut(func(e *envelope.Envelope) { e.Payload = json.RawMessage(`{"node_id":"m1"}`) }), k.node), "", ReasonBadSchema},
		{"wrong type", sealRaw(t, mut(func(e *envelope.Envelope) {
			var m map[string]any
			_ = json.Unmarshal(e.Payload, &m)
			m["restarts"] = "1"
			e.Payload, _ = json.Marshal(m)
		}), k.node), "", ReasonBadSchema},
		{"fractional integer", sealRaw(t, mut(func(e *envelope.Envelope) {
			var m map[string]any
			_ = json.Unmarshal(e.Payload, &m)
			m["uptime_s"] = 1.5
			e.Payload, _ = json.Marshal(m)
		}), k.node), "", ReasonBadSchema},
		{"extra property", sealRaw(t, mut(func(e *envelope.Envelope) {
			var m map[string]any
			_ = json.Unmarshal(e.Payload, &m)
			m["extra"] = true
			e.Payload, _ = json.Marshal(m)
		}), k.node), "", ReasonBadSchema},
		{"no payload", sealRaw(t, mut(func(e *envelope.Envelope) { e.Payload = nil }), k.node), "", ReasonBadSchema},
		{"enum", sealRaw(t, envelope.Envelope{Realm: "r1", Epoch: 2, Sender: "m1", Kind: "hello",
			Payload: json.RawMessage(`{"node_id":"m1","versions":{"core":"0.6.0"},"os":"plan9"}`)}, k.node), "", ReasonBadSchema},
	}
	c := NewChecker(nil, func() time.Time { return testNow })
	want := map[string]uint64{}
	for _, tc := range cases {
		_, err := c.Check(tc.raw, k.pins(), tc.from)
		var rej *Rejection
		if !errors.As(err, &rej) {
			t.Errorf("%s: err = %v, want *Rejection", tc.name, err)
			continue
		}
		if rej.Reason != tc.reason {
			t.Errorf("%s: reason = %s (%v), want %s", tc.name, rej.Reason, rej, tc.reason)
		}
		f := rej.Fields()
		if f["reason"] != tc.reason || f["sender"] == "" {
			t.Errorf("%s: fields = %v", tc.name, f)
		}
		want[tc.reason]++
	}
	got := c.Counters()
	for r, n := range want {
		if got[r] != n {
			t.Errorf("counter %s = %d, want %d", r, got[r], n)
		}
	}
}

func TestRejectionFields(t *testing.T) {
	r := &Rejection{Reason: ReasonStaleEpoch, Sender: "overlord", Kind: "node.ping", MsgID: "01X", Realm: "r1", Epoch: 1, PeerAddr: "100.64.0.1", Detail: "d"}
	f := r.Fields()
	want := map[string]any{"reason": "stale_epoch", "sender": "overlord", "kind": "node.ping", "msg_id": "01X",
		"realm_id": "r1", "epoch": int64(1), "peer_addr": "100.64.0.1", "detail": "d"}
	for k, v := range want {
		if f[k] != v {
			t.Errorf("%s = %v, want %v", k, f[k], v)
		}
	}
	if (&Rejection{Reason: ReasonUnsigned}).Fields()["sender"] != "unknown" {
		t.Error("empty sender must map to unknown")
	}
}

func TestCheckReplayedEpoch1FrameFromPeer(t *testing.T) {
	k := newKeys(t)
	ep1Env := envelope.Envelope{
		V:       envelope.CurrentVersion,
		Realm:   "r1",
		Epoch:   1,
		MsgID:   envelope.NewULID(),
		Sender:  "overlord",
		Seq:     1,
		TS:      testNow.Format(time.RFC3339Nano),
		Kind:    "node.ping",
		Origin:  envelope.OriginCore,
		Payload: json.RawMessage(`{"nonce":"ep1"}`),
	}
	sealed, err := envelope.Seal(ep1Env, k.realm)
	if err != nil {
		t.Fatalf("seal epoch-1 frame: %v", err)
	}
	raw, err := json.Marshal(sealed)
	if err != nil {
		t.Fatalf("marshal epoch-1 frame: %v", err)
	}

	// Sanity check: the raw bytes are genuinely valid under the real overlord key at MinEpoch 1.
	pinsEp1 := k.pins()
	pinsEp1.MinEpoch = 1
	pinsEp1.KnownKinds = DefaultKinds().Known()
	if _, err := envelope.Open(raw, pinsEp1, testNow); err != nil {
		t.Fatalf("epoch-1 frame failed Open at MinEpoch=1: %v", err)
	}

	// Once minion pins advance to MinEpoch 2, replaying the exact epoch-1 bytes from a peer address must fail loudly.
	c := NewChecker(nil, func() time.Time { return testNow })
	const peerAddr = "100.64.0.10"
	_, err = c.Check(raw, k.pins(), peerAddr)
	var rej *Rejection
	if !errors.As(err, &rej) {
		t.Fatalf("Check err = %v, want *Rejection", err)
	}
	if rej.Reason != ReasonStaleEpoch {
		t.Fatalf("reason = %q, want %q (%v)", rej.Reason, ReasonStaleEpoch, rej)
	}
	if rej.PeerAddr != peerAddr || rej.Epoch != 1 || rej.Realm != "r1" || rej.MsgID != ep1Env.MsgID || rej.Sender != "overlord" {
		t.Fatalf("unexpected rejection metadata: %+v", rej)
	}
	if got := c.Counters()[ReasonStaleEpoch]; got != 1 {
		t.Fatalf("stale_epoch counter = %d, want 1", got)
	}
	fields := rej.Fields()
	if fields["reason"] != ReasonStaleEpoch || fields["peer_addr"] != peerAddr || fields["epoch"] != int64(1) {
		t.Fatalf("unexpected rejection fields: %+v", fields)
	}
}
