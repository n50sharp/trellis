package heartbeat

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/fleet"
)

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func newFakeClock(start time.Time) *fakeClock {
	return &fakeClock{now: start.UTC()}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Advance(d time.Duration) time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
	return c.now
}

type testRig struct {
	hub      *fleet.MemHub
	ovLink   *fleet.Link
	mnLink   *fleet.Link
	realmPub ed25519.PublicKey
	realmKey ed25519.PrivateKey
	nodePub  ed25519.PublicKey
	nodeKey  ed25519.PrivateKey
	clk      *fakeClock
}

func newTestRig(t *testing.T, clk *fakeClock) *testRig {
	t.Helper()
	realmPub, realmKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	nodePub, nodeKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	hub := fleet.NewMemHub()
	pins := func() envelope.Pins {
		return envelope.Pins{
			Realm:    "realm-1",
			MinEpoch: 1,
			Senders: map[string]ed25519.PublicKey{
				"overlord": realmPub,
				"m1":       nodePub,
			},
		}
	}
	epoch := func() int64 { return 1 }

	ovLink, err := fleet.NewLink(fleet.Config{
		Transport: hub.Client("overlord"),
		Sealer:    fleet.KeySealer(realmKey),
		NodeID:    "overlord",
		Realm:     "realm-1",
		Epoch:     epoch,
		Pins:      pins,
		Now:       clk.Now,
	})
	if err != nil {
		t.Fatal(err)
	}
	mnLink, err := fleet.NewLink(fleet.Config{
		Transport: hub.Client("m1"),
		Sealer:    fleet.KeySealer(nodeKey),
		NodeID:    "m1",
		Realm:     "realm-1",
		Epoch:     epoch,
		Pins:      pins,
		Now:       clk.Now,
	})
	if err != nil {
		t.Fatal(err)
	}
	return &testRig{
		hub:      hub,
		ovLink:   ovLink,
		mnLink:   mnLink,
		realmPub: realmPub,
		realmKey: realmKey,
		nodePub:  nodePub,
		nodeKey:  nodeKey,
		clk:      clk,
	}
}

func TestNewSenderValidationAndDefaults(t *testing.T) {
	clk := newFakeClock(time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC))
	rig := newTestRig(t, clk)

	if _, err := NewSender(SenderConfig{NodeID: "m1"}); err == nil {
		t.Fatal("expected error when Link is nil")
	}
	if _, err := NewSender(SenderConfig{Link: rig.mnLink}); err == nil {
		t.Fatal("expected error when NodeID is empty")
	}
	s, err := NewSender(SenderConfig{Link: rig.mnLink, NodeID: "m1"})
	if err != nil {
		t.Fatalf("NewSender: %v", err)
	}
	if s.cfg.Interval != DefaultInterval {
		t.Errorf("default Interval = %v, want %v", s.cfg.Interval, DefaultInterval)
	}
	if s.cfg.Timeout != DefaultTimeout {
		t.Errorf("default Timeout = %v, want %v", s.cfg.Timeout, DefaultTimeout)
	}
}

func TestSenderSendOnceAndLeaseReply(t *testing.T) {
	start := time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC)
	clk := newFakeClock(start)
	rig := newTestRig(t, clk)

	var gotPayload map[string]any
	wantUntil := start.Add(90 * time.Second)
	if err := rig.ovLink.OnKind("heartbeat", func(env envelope.Envelope, m fleet.Msg) error {
		if err := json.Unmarshal(env.Payload, &gotPayload); err != nil {
			return err
		}
		return rig.ovLink.Reply(env, m, "heartbeat.reply", map[string]any{
			"lease": map[string]any{
				"realm": "realm-1",
				"epoch": 1,
				"until": wantUntil.Format(time.RFC3339Nano),
			},
			"ts": clk.Now().Format(time.RFC3339Nano),
		})
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := rig.ovLink.Listen("trellis.v1.m.*.evt.heartbeat"); err != nil {
		t.Fatal(err)
	}

	var gotLease Lease
	var leaseCalls int
	s, err := NewSender(SenderConfig{
		Link:   rig.mnLink,
		NodeID: "m1",
		Now:    clk.Now,
		Info: func() Info {
			// Empty AuxVersion simulates aux being stopped.
			return Info{
				CoreVersion: "0.6.0",
				AuxVersion:  "",
				Restarts:    2,
				Probation:   true,
			}
		},
		OnReply: func(l Lease) {
			leaseCalls++
			gotLease = l
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	clk.Advance(30 * time.Second)
	if err := s.SendOnce(); err != nil {
		t.Fatalf("SendOnce: %v", err)
	}
	if s.Failures() != 0 {
		t.Errorf("Failures = %d, want 0", s.Failures())
	}
	if leaseCalls != 1 {
		t.Fatalf("OnReply calls = %d, want 1", leaseCalls)
	}
	if gotLease.Realm != "realm-1" || gotLease.Epoch != 1 || !gotLease.Until.Equal(wantUntil) {
		t.Errorf("gotLease = %+v, want realm-1 epoch 1 until %v", gotLease, wantUntil)
	}
	if gotPayload["node_id"] != "m1" || gotPayload["core_version"] != "0.6.0" || gotPayload["aux_version"] != "" {
		t.Errorf("payload = %v", gotPayload)
	}
	if gotPayload["probation"] != true || gotPayload["restarts"] != float64(2) || gotPayload["uptime_s"] != float64(30) {
		t.Errorf("payload numeric/bool fields = %v", gotPayload)
	}
	if gotPayload["ts"] != start.Add(30*time.Second).Format(time.RFC3339Nano) {
		t.Errorf("ts = %v", gotPayload["ts"])
	}
}

func TestSenderRunScheduleAndFailures(t *testing.T) {
	clk := newFakeClock(time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC))
	rig := newTestRig(t, clk)

	var recv atomic.Int32
	s, err := NewSender(SenderConfig{
		Link:     rig.mnLink,
		NodeID:   "m1",
		Interval: 15 * time.Millisecond,
		Timeout:  10 * time.Millisecond,
		Now:      clk.Now,
		Info:     func() Info { return Info{CoreVersion: "0.6.0"} },
	})
	if err != nil {
		t.Fatal(err)
	}

	// No listener yet: immediate beat + first tick(s) fail and are counted, never queued.
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.Run(ctx)
	}()

	deadline := time.Now().Add(time.Second)
	for s.Failures() < 2 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if s.Failures() < 2 {
		cancel()
		<-done
		t.Fatalf("expected >= 2 failures while overlord offline, got %d", s.Failures())
	}

	// Now attach overlord handler: next beat succeeds without replaying old failed beats.
	if err := rig.ovLink.OnKind("heartbeat", func(env envelope.Envelope, m fleet.Msg) error {
		recv.Add(1)
		return rig.ovLink.Reply(env, m, "heartbeat.reply", map[string]any{
			"lease": map[string]any{"realm": "realm-1", "epoch": 1, "until": clk.Now().Add(90 * time.Second).Format(time.RFC3339Nano)},
			"ts":    clk.Now().Format(time.RFC3339Nano),
		})
	}); err != nil {
		t.Fatal(err)
	}
	sub, err := rig.ovLink.Listen("trellis.v1.m.*.evt.heartbeat")
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Unsubscribe()

	deadline = time.Now().Add(time.Second)
	for recv.Load() < 2 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	<-done

	if recv.Load() < 2 {
		t.Fatalf("expected >= 2 successful beats after overlord online, got %d", recv.Load())
	}
}
