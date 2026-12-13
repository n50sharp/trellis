package live_test

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nats-io/nats.go"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/live"
	"trellis.dev/core/internal/natsx"
	"trellis.dev/core/internal/realm"
)

type fakeBus struct {
	mu        sync.Mutex
	connected bool
	gate      chan struct{}
	published []*nats.Msg
	notify    chan struct{}
}

func newFakeBus(connected bool) *fakeBus {
	return &fakeBus{connected: connected, notify: make(chan struct{}, 256)}
}

func (b *fakeBus) Connected() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.connected
}

func (b *fakeBus) PublishMsg(m *nats.Msg) error {
	b.mu.Lock()
	g := b.gate
	b.mu.Unlock()
	if g != nil {
		<-g
	}
	b.mu.Lock()
	cp := *m
	cp.Data = append([]byte(nil), m.Data...)
	b.published = append(b.published, &cp)
	b.mu.Unlock()
	select {
	case b.notify <- struct{}{}:
	default:
	}
	return nil
}

func (b *fakeBus) RequestMsg(context.Context, *nats.Msg) (*nats.Msg, error) {
	return nil, nats.ErrTimeout
}

func (b *fakeBus) Subscribe(string, nats.MsgHandler) (*nats.Subscription, error) {
	return nil, nil
}

func (b *fakeBus) FlushTimeout(time.Duration) error { return nil }

func TestPublisherLinkDownAndBufferNewestWins(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	bus := newFakeBus(false)
	svc, err := live.New(live.Config{
		Role:    "minion",
		NodeID:  "m-1",
		Realm:   "r_01",
		Epoch:   func() int64 { return 3 },
		NodeKey: priv,
		Pins: func() envelope.Pins {
			return envelope.Pins{Realm: "r_01", MinEpoch: 3, Senders: map[string]ed25519.PublicKey{"m-1": pub}}
		},
		Bus: bus,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()

	// Link down -> dropped=true, err=nil.
	dropped, err := svc.Publish(context.Background(), "", live.Header{
		Kind: "live.frame", PaneID: "p-1", BodyType: "image/jpeg",
	}, []byte("jpg"))
	if err != nil || !dropped {
		t.Fatalf("link down: dropped=%v err=%v, want true/nil", dropped, err)
	}

	// Origin core refused when publisher has no RealmKey.
	_, err = svc.Publish(context.Background(), "m-1", live.Header{
		Kind: "live.lease", PaneID: "p-1", BodyType: "application/json",
	}, []byte(`{}`))
	if err == nil {
		t.Fatal("expected error for origin core without RealmKey")
	}

	// Bring link up and block drain worker to fill 64-message per-pane buffer.
	gate := make(chan struct{})
	bus.mu.Lock()
	bus.connected = true
	bus.gate = gate
	bus.mu.Unlock()

	// Send first frame to occupy the drain goroutine on gate, then 64 buffered frames, then 2 overflow frames.
	// Wait until the first frame reaches PublishMsg so buffer count is deterministic.
	if d, err := svc.Publish(context.Background(), "", live.Header{
		Kind: "live.frame", PaneID: "p-1", BodyType: "image/jpeg",
	}, []byte("f0")); err != nil || d {
		t.Fatalf("f0: dropped=%v err=%v", d, err)
	}
	// Give worker a moment to pick up f0 and block on gate.
	time.Sleep(20 * time.Millisecond)

	for i := 1; i <= live.PaneBufferCap; i++ {
		d, err := svc.Publish(context.Background(), "", live.Header{
			Kind: "live.frame", PaneID: "p-1", BodyType: "image/jpeg",
		}, []byte{byte(i)})
		if err != nil || d {
			t.Fatalf("msg %d: dropped=%v err=%v, want false/nil", i, d, err)
		}
	}
	// Overflow messages 65 and 66: newest wins, dropped=true.
	for i := 65; i <= 66; i++ {
		d, err := svc.Publish(context.Background(), "", live.Header{
			Kind: "live.frame", PaneID: "p-1", BodyType: "image/jpeg",
		}, []byte{byte(i)})
		if err != nil || !d {
			t.Fatalf("overflow msg %d: dropped=%v err=%v, want true/nil", i, d, err)
		}
	}
	// Different pane p-2 has its own buffer (not full).
	if d, err := svc.Publish(context.Background(), "", live.Header{
		Kind: "live.frame", PaneID: "p-2", BodyType: "image/jpeg",
	}, []byte("p2")); err != nil || d {
		t.Fatalf("p-2 msg: dropped=%v err=%v", d, err)
	}

	close(gate)
	deadline := time.Now().Add(2 * time.Second)
	for {
		bus.mu.Lock()
		n := len(bus.published)
		bus.mu.Unlock()
		if n == 1+live.PaneBufferCap+1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("published=%d, want %d", n, 1+live.PaneBufferCap+1)
		}
		<-bus.notify
	}

	bus.mu.Lock()
	msgs := append([]*nats.Msg(nil), bus.published...)
	bus.mu.Unlock()

	v := live.NewVerifier(func() envelope.Pins {
		return envelope.Pins{Realm: "r_01", MinEpoch: 3, Senders: map[string]ed25519.PublicKey{"m-1": pub}}
	})
	var p1Seqs []int64
	var p1Bodies [][]byte
	for _, m := range msgs {
		hdr, err := v.Verify(m.Header.Get(live.HeaderLive), m.Header.Get(live.HeaderSig), m.Data, "m-1")
		if err != nil {
			t.Fatalf("Verify published msg on %s: %v", m.Subject, err)
		}
		if hdr.PaneID == "p-1" {
			p1Seqs = append(p1Seqs, hdr.Seq)
			p1Bodies = append(p1Bodies, m.Data)
		}
	}
	// p-1 got f0 plus newest 64 buffered frames (byte(1) and byte(2) evicted; byte(3)..byte(66) kept).
	if len(p1Seqs) != 1+live.PaneBufferCap {
		t.Fatalf("p-1 seq count=%d, want %d", len(p1Seqs), 1+live.PaneBufferCap)
	}
	if p1Seqs[0] <= 0 || string(p1Bodies[0]) != "f0" || p1Bodies[1][0] != 3 || p1Bodies[len(p1Bodies)-1][0] != 66 {
		t.Fatalf("p-1 bodies mismatch: first=%q second=%v last=%v", p1Bodies[0], p1Bodies[1], p1Bodies[len(p1Bodies)-1])
	}
	for i := 1; i < len(p1Seqs); i++ {
		if p1Seqs[i] <= p1Seqs[i-1] {
			t.Fatalf("p-1 seq not strictly increasing at %d: %d <= %d", i, p1Seqs[i], p1Seqs[i-1])
		}
	}
}

func TestPublisherOverlordAndNATSXFrameRelay(t *testing.T) {
	realmPub, realmPriv, _ := ed25519.GenerateKey(rand.Reader)
	minPub, minPriv, _ := ed25519.GenerateKey(rand.Reader)
	realmSender := realm.KeyFingerprint(realmPub)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ns, err := natsx.Start(natsx.Config{
		StateDir: t.TempDir(),
		Listener: ln,
		WhoIs:    func(string) (string, []string, error) { return "nodekey:m1", []string{natsx.TagMinion}, nil },
		Lookup:   func(k string) (string, bool) { return "m-1", k == "nodekey:m1" },
	})
	if err != nil {
		t.Fatal(err)
	}
	defer ns.Shutdown()

	ovNC, err := ns.Connect()
	if err != nil {
		t.Fatal(err)
	}
	defer ovNC.Close()
	minNC, err := nats.Connect("nats://"+ns.Addr().String(),
		nats.CustomInboxPrefix(natsx.InboxPrefix("m-1")), nats.NoReconnect())
	if err != nil {
		t.Fatal(err)
	}
	defer minNC.Close()

	ovPins := func() envelope.Pins {
		return envelope.Pins{
			Realm:    "r_01",
			MinEpoch: 2,
			Senders:  map[string]ed25519.PublicKey{"m-1": minPub, realmSender: realmPub},
		}
	}
	minPins := func() envelope.Pins {
		return envelope.Pins{
			Realm:    "r_01",
			MinEpoch: 2,
			Senders:  map[string]ed25519.PublicKey{realmSender: realmPub},
		}
	}

	ovSvc, err := live.New(live.Config{
		Role: "overlord", NodeID: "ov-1", Realm: "r_01", Epoch: func() int64 { return 2 }, NodeKey: minPriv, RealmKey: realmPriv, Pins: ovPins, Conn: ovNC,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer ovSvc.Close()

	minSvc, err := live.New(live.Config{
		Role: "minion", NodeID: "m-1", Realm: "r_01", Epoch: func() int64 { return 2 }, NodeKey: minPriv, Pins: minPins, Conn: minNC,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer minSvc.Close()

	// Overlord subscribes to frame/overlay/withheld; minion subscribes to watch/input.
	ovCh, ovCancel, err := ovSvc.Subscribe([]string{"live.frame", "live.overlay", "live.withheld"})
	if err != nil {
		t.Fatal(err)
	}
	defer ovCancel()
	minCh, minCancel, err := minSvc.Subscribe([]string{"live.watch", "live.input"})
	if err != nil {
		t.Fatal(err)
	}
	defer minCancel()

	// Minion publishes live.frame + live.withheld through real natsx.
	frameBody := []byte("\xff\xd8jpeg-frame")
	d, err := minSvc.Publish(context.Background(), "", live.Header{
		Kind: "live.frame", PaneID: "p-1", BodyType: "image/jpeg",
		Extra: map[string]json.RawMessage{"t_ms": json.RawMessage(`100`)},
	}, frameBody)
	if err != nil || d {
		t.Fatalf("minion publish frame: dropped=%v err=%v", d, err)
	}
	select {
	case msg := <-ovCh:
		if msg.Header.Kind != "live.frame" || msg.Header.Sender != "m-1" || msg.Header.Origin != "aux" || string(msg.Body) != string(frameBody) {
			t.Fatalf("overlord got unexpected frame: %+v", msg)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timeout waiting for frame on overlord")
	}

	// Overlord publishes live.input (origin core, signed with realm key) through real natsx.
	inputBody := []byte(`{"events":[],"lease_id":"l-1","login":"cheng","pane_id":"p-1","sent_at":"2026-11-23T10:00:00Z","seq":1}`)
	d, err = ovSvc.Publish(context.Background(), "m-1", live.Header{
		Kind: "live.input", Origin: "core", PaneID: "p-1", BodyType: "application/json",
	}, inputBody)
	if err != nil || d {
		t.Fatalf("overlord publish input: dropped=%v err=%v", d, err)
	}
	select {
	case msg := <-minCh:
		if msg.Header.Kind != "live.input" || msg.Header.Origin != "core" || msg.Header.Sender != realmSender {
			t.Fatalf("minion got unexpected input: %+v", msg)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timeout waiting for input on minion")
	}

	// Overlord publishes live.watch (O2M, origin aux): must sign with RealmKey even when NodeKey is set,
	// and must not echo back into overlord's own verifier drop counters.
	watchBody := []byte(`{"pane_id":"*","profile":"thumb","until":"2026-11-23T10:00:15Z","viewer_id":"v1"}`)
	d, err = ovSvc.Publish(context.Background(), "m-1", live.Header{
		Kind: "live.watch", BodyType: "application/json",
	}, watchBody)
	if err != nil || d {
		t.Fatalf("overlord publish watch: dropped=%v err=%v", d, err)
	}
	select {
	case msg := <-minCh:
		if msg.Header.Kind != "live.watch" || msg.Header.Origin != "aux" || msg.Header.Sender != realmSender {
			t.Fatalf("minion got unexpected watch: %+v", msg)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timeout waiting for watch on minion")
	}
	if len(ovSvc.Verifier().Counters()) != 0 {
		t.Fatalf("overlord verifier unexpected drops: %v", ovSvc.Verifier().Counters())
	}
}

func TestRequestReplyTimeoutAndOrigin(t *testing.T) {
	realmPub, realmPriv, _ := ed25519.GenerateKey(rand.Reader)
	minPub, minPriv, _ := ed25519.GenerateKey(rand.Reader)
	realmSender := realm.KeyFingerprint(realmPub)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ns, err := natsx.Start(natsx.Config{
		StateDir: t.TempDir(),
		Listener: ln,
		WhoIs:    func(string) (string, []string, error) { return "nodekey:m1", []string{natsx.TagMinion}, nil },
		Lookup:   func(k string) (string, bool) { return "m-1", k == "nodekey:m1" },
	})
	if err != nil {
		t.Fatal(err)
	}
	defer ns.Shutdown()

	ovNC, err := ns.Connect()
	if err != nil {
		t.Fatal(err)
	}
	defer ovNC.Close()

	// Subscribe minion on live.lease without replying so Request hits timeout (not no-responders).
	minNC, err := nats.Connect("nats://"+ns.Addr().String(),
		nats.CustomInboxPrefix(natsx.InboxPrefix("m-1")), nats.NoReconnect())
	if err != nil {
		t.Fatal(err)
	}
	defer minNC.Close()
	noReplySub, err := minNC.Subscribe("trellis.v1.m.m-1.live.lease", func(*nats.Msg) {})
	if err != nil {
		t.Fatal(err)
	}
	if err := minNC.Flush(); err != nil {
		t.Fatal(err)
	}

	ovSvc, err := live.New(live.Config{
		Role: "overlord", Realm: "r_01", Epoch: func() int64 { return 1 }, RealmKey: realmPriv,
		Pins: func() envelope.Pins {
			return envelope.Pins{Realm: "r_01", MinEpoch: 1, Senders: map[string]ed25519.PublicKey{"m-1": minPub, realmSender: realmPub}}
		},
		Conn: ovNC,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer ovSvc.Close()

	// Request timeout returns E_TIMEOUT.
	_, err = ovSvc.Request(context.Background(), "m-1", "live.lease", []byte(`{"pane_id":"p-1"}`), 150*time.Millisecond)
	var e *errs.Error
	if !errors.As(err, &e) || e.Code != errs.E_TIMEOUT {
		t.Fatalf("Request timeout err = %v, want E_TIMEOUT", err)
	}

	// Request with origin aux kind refused.
	if _, err := ovSvc.Request(context.Background(), "m-1", "live.watch", []byte(`{}`), 150*time.Millisecond); err == nil {
		t.Fatal("expected Request to reject origin aux kind")
	}

	// Reply claiming origin core signed with minion node key is rejected by Request.
	_ = noReplySub.Unsubscribe()
	if _, err := minNC.Subscribe("trellis.v1.m.m-1.live.lease", func(m *nats.Msg) {
		body := []byte(`{"ok":true}`)
		cid := "forged"
		h := live.Header{
			V: 1, Realm: "r_01", Epoch: 1, Sender: "m-1", Kind: "live.lease", Origin: envelope.OriginCore,
			PaneID: "p-1", Seq: 1, TS: time.Now().UTC().Format(time.RFC3339Nano), CorrID: &cid,
			BodyType: "application/json", BodyLen: len(body), BodySHA256: live.BodySHA256(body),
		}
		lB64, sB64, _ := live.Sign(h, minPriv)
		_ = m.RespondMsg(&nats.Msg{Header: nats.Header{live.HeaderLive: {lB64}, live.HeaderSig: {sB64}}, Data: body})
	}); err != nil {
		t.Fatal(err)
	}
	_ = minNC.Flush()
	_, err = ovSvc.Request(context.Background(), "m-1", "live.lease", []byte(`{"pane_id":"p-1"}`), 500*time.Millisecond)
	var de *live.DropError
	if !errors.As(err, &de) || de.Reason != live.ReasonOriginMismatch {
		t.Fatalf("forged origin core reply err = %v, want DropError(%s)", err, live.ReasonOriginMismatch)
	}
}

func TestPublisherRestartAgainstLongLivedVerifier(t *testing.T) {
	realmPub, realmPriv, _ := ed25519.GenerateKey(rand.Reader)
	minPub, minPriv, _ := ed25519.GenerateKey(rand.Reader)
	realmSender := realm.KeyFingerprint(realmPub)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ns, err := natsx.Start(natsx.Config{
		StateDir: t.TempDir(),
		Listener: ln,
		WhoIs:    func(string) (string, []string, error) { return "nodekey:m1", []string{natsx.TagMinion}, nil },
		Lookup:   func(k string) (string, bool) { return "m-1", k == "nodekey:m1" },
	})
	if err != nil {
		t.Fatal(err)
	}
	defer ns.Shutdown()

	ovNC, err := ns.Connect()
	if err != nil {
		t.Fatal(err)
	}
	defer ovNC.Close()
	minNC, err := nats.Connect("nats://"+ns.Addr().String(),
		nats.CustomInboxPrefix(natsx.InboxPrefix("m-1")), nats.NoReconnect())
	if err != nil {
		t.Fatal(err)
	}
	defer minNC.Close()

	ovPins := func() envelope.Pins {
		return envelope.Pins{Realm: "r_01", MinEpoch: 2, Senders: map[string]ed25519.PublicKey{"m-1": minPub, realmSender: realmPub}}
	}
	minPins := func() envelope.Pins {
		return envelope.Pins{Realm: "r_01", MinEpoch: 2, Senders: map[string]ed25519.PublicKey{realmSender: realmPub}}
	}

	t0 := time.Date(2026, 11, 23, 10, 0, 0, 0, time.UTC)
	ovClock := t0
	minClock := t0

	minSvc1, err := live.New(live.Config{
		Role: "minion", NodeID: "m-1", Realm: "r_01", Epoch: func() int64 { return 2 },
		NodeKey: minPriv, Pins: minPins, Conn: minNC, Now: func() time.Time { return minClock },
	})
	if err != nil {
		t.Fatal(err)
	}
	defer minSvc1.Close()
	minCh, minCancel, err := minSvc1.Subscribe([]string{"live.watch", "live.lease", "live.input"})
	if err != nil {
		t.Fatal(err)
	}
	defer minCancel()

	ovSvc1, err := live.New(live.Config{
		Role: "overlord", Realm: "r_01", Epoch: func() int64 { return 2 },
		RealmKey: realmPriv, Pins: ovPins, Conn: ovNC, Now: func() time.Time { return ovClock },
	})
	if err != nil {
		t.Fatal(err)
	}

	replyLease := func(svc *live.Service) {
		t.Helper()
		for {
			select {
			case m := <-minCh:
				if m.Header.Kind == "live.lease" && m.Header.CorrID != nil {
					if err := svc.Reply(context.Background(), *m.Header.CorrID, []byte(`{"ok":true}`)); err != nil {
						t.Errorf("Reply: %v", err)
					}
					return
				}
			case <-time.After(2 * time.Second):
				t.Error("timeout waiting for live.lease on minion")
				return
			}
		}
	}

	// Send watch, input, and lease request-reply before overlord restart.
	if d, err := ovSvc1.Publish(context.Background(), "m-1", live.Header{Kind: "live.watch", BodyType: "application/json"}, []byte(`{"pane_id":"*"}`)); err != nil || d {
		t.Fatalf("ov1 watch: d=%v err=%v", d, err)
	}
	if d, err := ovSvc1.Publish(context.Background(), "m-1", live.Header{Kind: "live.input", Origin: "core", PaneID: "p-1", BodyType: "application/json"}, []byte(`{"seq":1}`)); err != nil || d {
		t.Fatalf("ov1 input: d=%v err=%v", d, err)
	}
	waitKinds := func(ch <-chan live.Message, kinds ...string) {
		t.Helper()
		want := map[string]bool{}
		for _, k := range kinds {
			want[k] = true
		}
		deadline := time.After(2 * time.Second)
		for len(want) > 0 {
			select {
			case m := <-ch:
				delete(want, m.Header.Kind)
			case <-deadline:
				t.Fatalf("timeout waiting for kinds %v", want)
			}
		}
	}
	waitKinds(minCh, "live.watch", "live.input")

	go replyLease(minSvc1)
	if _, err := ovSvc1.Request(context.Background(), "m-1", "live.lease", []byte(`{"pane_id":"p-1"}`), time.Second); err != nil {
		t.Fatalf("ov1 lease Request: %v", err)
	}
	ovSvc1.Close()

	// Restart overlord core at same epoch against long-lived minion.
	ovClock = t0.Add(50 * time.Millisecond)
	ovSvc2, err := live.New(live.Config{
		Role: "overlord", Realm: "r_01", Epoch: func() int64 { return 2 },
		RealmKey: realmPriv, Pins: ovPins, Conn: ovNC, Now: func() time.Time { return ovClock },
	})
	if err != nil {
		t.Fatal(err)
	}
	defer ovSvc2.Close()
	ovCh, ovCancel, err := ovSvc2.Subscribe([]string{"live.frame"})
	if err != nil {
		t.Fatal(err)
	}
	defer ovCancel()

	if d, err := ovSvc2.Publish(context.Background(), "m-1", live.Header{Kind: "live.watch", BodyType: "application/json"}, []byte(`{"pane_id":"*"}`)); err != nil || d {
		t.Fatalf("ov2 watch: d=%v err=%v", d, err)
	}
	if d, err := ovSvc2.Publish(context.Background(), "m-1", live.Header{Kind: "live.input", Origin: "core", PaneID: "p-1", BodyType: "application/json"}, []byte(`{"seq":2}`)); err != nil || d {
		t.Fatalf("ov2 input: d=%v err=%v", d, err)
	}
	waitKinds(minCh, "live.watch", "live.input")

	go replyLease(minSvc1)
	if _, err := ovSvc2.Request(context.Background(), "m-1", "live.lease", []byte(`{"pane_id":"p-1"}`), time.Second); err != nil {
		t.Fatalf("ov2 lease Request after restart: %v", err)
	}
	if drops := minSvc1.Verifier().Counters(); len(drops) != 0 {
		t.Fatalf("minion verifier dropped messages after overlord restart: %v", drops)
	}

	// Also verify minion restart on surviving pane_id p-1 against long-lived overlord.
	if d, err := minSvc1.Publish(context.Background(), "", live.Header{Kind: "live.frame", PaneID: "p-1", BodyType: "image/jpeg"}, []byte("f1")); err != nil || d {
		t.Fatalf("min1 frame: d=%v err=%v", d, err)
	}
	waitKinds(ovCh, "live.frame")
	minSvc1.Close()

	minClock = t0.Add(50 * time.Millisecond)
	minSvc2, err := live.New(live.Config{
		Role: "minion", NodeID: "m-1", Realm: "r_01", Epoch: func() int64 { return 2 },
		NodeKey: minPriv, Pins: minPins, Conn: minNC, Now: func() time.Time { return minClock },
	})
	if err != nil {
		t.Fatal(err)
	}
	defer minSvc2.Close()
	if d, err := minSvc2.Publish(context.Background(), "", live.Header{Kind: "live.frame", PaneID: "p-1", BodyType: "image/jpeg"}, []byte("f2")); err != nil || d {
		t.Fatalf("min2 frame: d=%v err=%v", d, err)
	}
	waitKinds(ovCh, "live.frame")
	if drops := ovSvc2.Verifier().Counters(); len(drops) != 0 {
		t.Fatalf("overlord verifier dropped frame after minion restart: %v", drops)
	}
}

func TestPublisherPaneIdleCleanupAndMaxPanes(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	gate := make(chan struct{})
	bus := newFakeBus(true)
	bus.gate = gate

	svc, err := live.New(live.Config{
		Role: "minion", NodeID: "m-1", Realm: "r_01", Epoch: func() int64 { return 1 }, NodeKey: priv,
		Pins: func() envelope.Pins {
			return envelope.Pins{Realm: "r_01", MinEpoch: 1, Senders: map[string]ed25519.PublicKey{"m-1": pub}}
		},
		Bus:      bus,
		PaneIdle: 25 * time.Millisecond,
		MaxPanes: 3,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()

	for _, pane := range []string{"p-1", "p-2", "p-3"} {
		d, err := svc.Publish(context.Background(), "", live.Header{Kind: "live.frame", PaneID: pane, BodyType: "image/jpeg"}, []byte(pane))
		if err != nil || d {
			t.Fatalf("%s: dropped=%v err=%v", pane, d, err)
		}
	}
	// 4th distinct pane while 3 panes are active hits MaxPanes and drops.
	if d, err := svc.Publish(context.Background(), "", live.Header{Kind: "live.frame", PaneID: "p-4", BodyType: "image/jpeg"}, []byte("p-4")); err != nil || !d {
		t.Fatalf("p-4 at MaxPanes: dropped=%v err=%v, want true/nil", d, err)
	}
	if got := svc.ActivePanes(); got != 3 {
		t.Fatalf("ActivePanes = %d, want 3", got)
	}

	bus.mu.Lock()
	bus.gate = nil
	bus.mu.Unlock()
	close(gate)

	deadline := time.Now().Add(time.Second)
	for svc.ActivePanes() > 0 {
		if time.Now().After(deadline) {
			t.Fatalf("idle panes not cleaned up: ActivePanes=%d", svc.ActivePanes())
		}
		time.Sleep(10 * time.Millisecond)
	}

	// After idle cleanup, p-4 succeeds.
	if d, err := svc.Publish(context.Background(), "", live.Header{Kind: "live.frame", PaneID: "p-4", BodyType: "image/jpeg"}, []byte("p-4-ok")); err != nil || d {
		t.Fatalf("p-4 after cleanup: dropped=%v err=%v", d, err)
	}
}

// A minion that joined quarantined learns its fleet node id and key only when the owner approves it, after the live
// service started: Config.Node is read on every publish, so the first frame after the approval goes out signed.
func TestPublishUsesTheNodeIdentityOnceItIsKnown(t *testing.T) {
	_, priv, _ := ed25519.GenerateKey(rand.Reader)
	var mu sync.Mutex
	id, key := "", ed25519.PrivateKey(nil)
	bus := newFakeBus(true)
	svc, err := live.New(live.Config{
		Role: "minion", NodeID: "n-local", Realm: "r_01", Epoch: func() int64 { return 3 },
		Node: func() (string, ed25519.PrivateKey) { mu.Lock(); defer mu.Unlock(); return id, key },
		Pins: func() envelope.Pins { return envelope.Pins{Realm: "r_01", MinEpoch: 3} },
		Bus:  bus,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()
	h := live.Header{Kind: "live.frame", PaneID: "p-1", BodyType: "image/jpeg"}
	if _, err := svc.Publish(context.Background(), "", h, []byte("jpg")); err == nil || !strings.Contains(err.Error(), "signing key") {
		t.Fatalf("before the approval: want the signing key refusal, got %v", err)
	}
	mu.Lock()
	id, key = "n_approved", priv
	mu.Unlock()
	if d, err := svc.Publish(context.Background(), "", h, []byte("jpg")); err != nil || d {
		t.Fatalf("after the approval: dropped=%v err=%v", d, err)
	}
	select {
	case <-bus.notify:
	case <-time.After(2 * time.Second):
		t.Fatal("no frame published after the approval")
	}
	bus.mu.Lock()
	defer bus.mu.Unlock()
	if len(bus.published) != 1 || !strings.Contains(bus.published[0].Subject, "n_approved") {
		t.Fatalf("published %d, subject %q: want one frame on the approved node's subject", len(bus.published), bus.published[0].Subject)
	}
}

// An overlord-local pane: the overlord's own pane controller subscribes to live.watch/lease/input, the canvas
// publishes live.watch to the overlord's own node, and the pane's frames reach the canvas, all in process.
func TestOverlordLocalPaneLoopback(t *testing.T) {
	_, realmPriv, _ := ed25519.GenerateKey(rand.Reader)
	svc, err := live.New(live.Config{
		Role: "overlord", NodeID: "n-ov", Realm: "r_01", Epoch: func() int64 { return 1 }, RealmKey: realmPriv,
		Pins: func() envelope.Pins { return envelope.Pins{Realm: "r_01", MinEpoch: 1} },
		Bus:  newFakeBus(false),
	})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()

	ctrl, cancelCtrl, err := svc.Subscribe([]string{"live.watch", "live.lease", "live.input"})
	if err != nil {
		t.Fatalf("overlord must accept the pane controller kinds: %v", err)
	}
	defer cancelCtrl()
	canvas, cancelCanvas, err := svc.Subscribe([]string{"live.frame", "live.overlay", "live.withheld"})
	if err != nil {
		t.Fatal(err)
	}
	defer cancelCanvas()
	for _, bad := range []string{"live.bogus", "live.reply", "frame.x"} {
		if _, _, err := svc.Subscribe([]string{bad}); err == nil {
			t.Fatalf("kind %q must still be rejected on the overlord", bad)
		}
	}

	watch := []byte(`{"pane_id":"p-1","profile":"full","viewer_id":"v1"}`)
	if d, err := svc.Publish(context.Background(), "n-ov", live.Header{Kind: "live.watch", PaneID: "p-1", BodyType: "application/json"}, watch); err != nil || d {
		t.Fatalf("publish watch to own node: dropped=%v err=%v", d, err)
	}
	select {
	case m := <-ctrl:
		if m.Header.Kind != "live.watch" || string(m.Body) != string(watch) {
			t.Fatalf("controller got %+v", m)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("controller never received the local live.watch")
	}

	if d, err := svc.Publish(context.Background(), "", live.Header{Kind: "live.frame", PaneID: "p-1", BodyType: "image/jpeg"}, []byte("jpg")); err != nil || d {
		t.Fatalf("publish local frame: dropped=%v err=%v", d, err)
	}
	select {
	case m := <-canvas:
		if m.Header.Kind != "live.frame" || m.Header.PaneID != "p-1" || string(m.Body) != "jpg" {
			t.Fatalf("canvas got %+v", m)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("canvas never received the local frame")
	}
}

// Request to the overlord's own node is answered in process by the local pane controller (lease then input);
// an unknown node still has no responder and fails E_UNAVAILABLE rather than hanging.
func TestOverlordLocalRequestLoopback(t *testing.T) {
	_, realmPriv, _ := ed25519.GenerateKey(rand.Reader)
	svc, err := live.New(live.Config{
		Role: "overlord", NodeID: "n-ov", Realm: "r_01", Epoch: func() int64 { return 1 }, RealmKey: realmPriv,
		Pins: func() envelope.Pins { return envelope.Pins{Realm: "r_01", MinEpoch: 1} },
		Bus:  newFakeBus(false),
	})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()
	ctrl, cancel, err := svc.Subscribe([]string{"live.lease", "live.input"})
	if err != nil {
		t.Fatal(err)
	}
	defer cancel()
	go func() {
		for m := range ctrl {
			if m.Header.CorrID == nil {
				continue
			}
			_ = svc.Reply(context.Background(), *m.Header.CorrID, []byte(`{"ok":true,"state":"human"}`))
		}
	}()
	for _, kind := range []string{"live.lease", "live.input"} {
		rep, err := svc.Request(context.Background(), "n-ov", kind, []byte(`{"pane_id":"p-1","op":"take_over"}`), 2*time.Second)
		if err != nil {
			t.Fatalf("%s local request: %v", kind, err)
		}
		if string(rep.Body) != `{"ok":true,"state":"human"}` || rep.Header.CorrID == nil {
			t.Fatalf("%s reply %+v", kind, rep)
		}
	}
	// A kind nobody subscribes to locally has no responder.
	cancel()
	if _, err := svc.Request(context.Background(), "n-ov", "live.lease", []byte(`{"pane_id":"p-1"}`), time.Second); err == nil || !strings.Contains(err.Error(), "E_UNAVAILABLE") {
		t.Fatalf("no local subscriber: want E_UNAVAILABLE, got %v", err)
	}
	// Another node still goes over the bus (fake bus: no responders).
	if _, err := svc.Request(context.Background(), "n-unknown", "live.lease", []byte(`{"pane_id":"p-1"}`), time.Second); err == nil {
		t.Fatal("unknown node must not succeed")
	}
}
