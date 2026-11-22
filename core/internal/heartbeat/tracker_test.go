package heartbeat

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/ledger"
)

func openTestLedger(t *testing.T) *ledger.Writer {
	t.Helper()
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "overlord")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	t.Cleanup(func() { _ = w.Close() })
	return w
}

func readHealthEvents(t *testing.T, w *ledger.Writer) []map[string]any {
	t.Helper()
	evs, err := w.Read(1, 100)
	if err != nil {
		t.Fatalf("ledger.Read: %v", err)
	}
	var out []map[string]any
	for _, ev := range evs {
		if ev.Kind != events.KindNodeHealth {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal(ev.Payload, &m); err != nil {
			t.Fatalf("unmarshal node_health payload: %v", err)
		}
		out = append(out, m)
	}
	return out
}

func TestTrackerHealthyMissedRecoveryAndSnapshot(t *testing.T) {
	ctx := context.Background()
	start := time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC)
	clk := newFakeClock(start)
	rig := newTestRig(t, clk)
	w := openTestLedger(t)

	tr := NewTracker(TrackerConfig{
		Link:     rig.ovLink,
		Appender: w,
		Now:      clk.Now,
		Lease: func() Lease {
			return Lease{
				Realm: "realm-1",
				Epoch: 1,
				Until: clk.Now().Add(90 * time.Second),
			}
		},
	})
	if err := rig.ovLink.OnKind("heartbeat", tr.Handler()); err != nil {
		t.Fatal(err)
	}
	sub, err := rig.ovLink.Listen("trellis.v1.m.*.evt.heartbeat")
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Unsubscribe()

	var leases []Lease
	info := Info{CoreVersion: "0.6.0", AuxVersion: "", Restarts: 3, Probation: true}
	sender, err := NewSender(SenderConfig{
		Link:    rig.mnLink,
		NodeID:  "m1",
		Now:     clk.Now,
		Info:    func() Info { return info },
		OnReply: func(l Lease) { leases = append(leases, l) },
	})
	if err != nil {
		t.Fatal(err)
	}

	// First beat sets healthy silently (no node_health event).
	if err := sender.SendOnce(); err != nil {
		t.Fatalf("beat 1: %v", err)
	}
	if len(leases) != 1 || leases[0].Realm != "realm-1" || !leases[0].Until.Equal(start.Add(90*time.Second)) {
		t.Fatalf("leases after beat 1 = %+v", leases)
	}
	if evs := readHealthEvents(t, w); len(evs) != 0 {
		t.Fatalf("expected 0 node_health events after first beat, got %v", evs)
	}
	st, ok := tr.State("m1")
	if !ok || st.State != StateHealthy || st.Missed != 0 || st.Info != info || !st.LastSeen.Equal(start) {
		t.Fatalf("State(m1) = %+v, ok=%v", st, ok)
	}

	// Beat on schedule for 2 more intervals -> still healthy, still 0 events.
	for i := 0; i < 2; i++ {
		clk.Advance(15 * time.Second)
		if err := sender.SendOnce(); err != nil {
			t.Fatalf("beat %d: %v", i+2, err)
		}
		if err := tr.Check(ctx); err != nil {
			t.Fatalf("Check: %v", err)
		}
	}
	if len(leases) != 3 {
		t.Fatalf("leases = %d, want 3", len(leases))
	}
	if evs := readHealthEvents(t, w); len(evs) != 0 {
		t.Fatalf("expected 0 events while healthy, got %v", evs)
	}

	lastBeat := clk.Now()

	// Miss 1 and 2 intervals -> still healthy.
	clk.Advance(15 * time.Second)
	if err := tr.Check(ctx); err != nil {
		t.Fatal(err)
	}
	clk.Advance(15 * time.Second)
	if err := tr.Check(ctx); err != nil {
		t.Fatal(err)
	}
	if st, _ := tr.State("m1"); st.State != StateHealthy || st.Missed != 2 {
		t.Fatalf("after 2 missed: %+v", st)
	}
	if evs := readHealthEvents(t, w); len(evs) != 0 {
		t.Fatalf("expected 0 events after 2 missed, got %v", evs)
	}

	// Miss 3rd interval (45 s) -> exactly one unhealthy event.
	clk.Advance(15 * time.Second)
	if err := tr.Check(ctx); err != nil {
		t.Fatal(err)
	}
	evs := readHealthEvents(t, w)
	if len(evs) != 1 {
		t.Fatalf("expected 1 node_health event, got %d: %v", len(evs), evs)
	}
	if evs[0]["node_id"] != "m1" || evs[0]["state"] != StateUnhealthy || evs[0]["missed"] != float64(3) || evs[0]["last_seen"] != lastBeat.Format(time.RFC3339Nano) {
		t.Fatalf("unhealthy event = %v", evs[0])
	}

	// Miss 4th interval -> still unhealthy, NO duplicate event.
	clk.Advance(15 * time.Second)
	if err := tr.Check(ctx); err != nil {
		t.Fatal(err)
	}
	if st, _ := tr.State("m1"); st.State != StateUnhealthy || st.Missed != 4 {
		t.Fatalf("after 4 missed: %+v", st)
	}
	if evs := readHealthEvents(t, w); len(evs) != 1 {
		t.Fatalf("expected still 1 event while staying unhealthy, got %d", len(evs))
	}

	// Recovery beat -> exactly one healthy event.
	clk.Advance(5 * time.Second)
	recoverAt := clk.Now()
	info.AuxVersion = "0.6.1"
	if err := sender.SendOnce(); err != nil {
		t.Fatalf("recovery beat: %v", err)
	}
	evs = readHealthEvents(t, w)
	if len(evs) != 2 {
		t.Fatalf("expected 2 events after recovery, got %d: %v", len(evs), evs)
	}
	if evs[1]["node_id"] != "m1" || evs[1]["state"] != StateHealthy {
		t.Fatalf("recovery event = %v", evs[1])
	}

	// Subsequent healthy beat -> no extra event.
	clk.Advance(15 * time.Second)
	if err := sender.SendOnce(); err != nil {
		t.Fatalf("post-recovery beat: %v", err)
	}
	if evs := readHealthEvents(t, w); len(evs) != 2 {
		t.Fatalf("expected still 2 events, got %d", len(evs))
	}

	snap := tr.Snapshot()
	if len(snap) != 1 || snap[0].NodeID != "m1" || snap[0].State != StateHealthy || snap[0].Missed != 0 || snap[0].Info.AuxVersion != "0.6.1" || snap[0].LastSeen.Before(recoverAt) {
		t.Fatalf("Snapshot = %+v", snap)
	}

	if err := w.Verify(0); err != nil {
		t.Fatalf("ledger Verify: %v", err)
	}
}

func TestTrackerKnownNeverBeatingGoesUnhealthyAfter45s(t *testing.T) {
	ctx := context.Background()
	start := time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC)
	clk := newFakeClock(start)
	w := openTestLedger(t)

	tr := NewTracker(TrackerConfig{
		Appender: w,
		Now:      clk.Now,
		Known: func(context.Context) ([]string, error) {
			return []string{"m2", "m1"}, nil
		},
	})

	// Before 45 s: Known nodes exist in Snapshot as healthy without events.
	clk.Advance(30 * time.Second)
	if err := tr.Check(ctx); err != nil {
		t.Fatal(err)
	}
	if evs := readHealthEvents(t, w); len(evs) != 0 {
		t.Fatalf("expected 0 events at 30 s, got %v", evs)
	}
	snap := tr.Snapshot()
	if len(snap) != 2 || snap[0].NodeID != "m1" || snap[1].NodeID != "m2" {
		t.Fatalf("Snapshot = %+v", snap)
	}

	// At 45 s from tracker start: both never-beating Known nodes go unhealthy.
	clk.Advance(15 * time.Second)
	if err := tr.Check(ctx); err != nil {
		t.Fatal(err)
	}
	evs := readHealthEvents(t, w)
	if len(evs) != 2 {
		t.Fatalf("expected 2 unhealthy events at 45 s, got %d: %v", len(evs), evs)
	}
	if evs[0]["node_id"] != "m1" || evs[1]["node_id"] != "m2" || evs[0]["state"] != StateUnhealthy || evs[0]["last_seen"] != "" {
		t.Fatalf("events = %v", evs)
	}

	// Re-checking does not emit duplicate unhealthy events.
	clk.Advance(15 * time.Second)
	if err := tr.Check(ctx); err != nil {
		t.Fatal(err)
	}
	if evs := readHealthEvents(t, w); len(evs) != 2 {
		t.Fatalf("expected still 2 events, got %d", len(evs))
	}
}

func TestTrackerRefusesSpoofedNodeID(t *testing.T) {
	start := time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC)
	clk := newFakeClock(start)
	rig := newTestRig(t, clk)
	w := openTestLedger(t)

	tr := NewTracker(TrackerConfig{
		Link:     rig.ovLink,
		Appender: w,
		Now:      clk.Now,
	})
	h := tr.Handler()
	if err := rig.ovLink.OnKind("heartbeat", h); err != nil {
		t.Fatal(err)
	}
	sub, err := rig.ovLink.Listen("trellis.v1.m.*.evt.heartbeat")
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Unsubscribe()

	spoofed := beatPayload{
		NodeID:      "m2",
		CoreVersion: "0.6.0",
		AuxVersion:  "",
		Restarts:    0,
		Probation:   false,
		UptimeS:     1,
		TS:          start.Format(time.RFC3339Nano),
	}

	// Direct Handler check returns an error.
	env, err := rig.mnLink.Seal("heartbeat", spoofed, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := h(env, fleet.Msg{Reply: "_INBOX.m1.1"}); err == nil {
		t.Fatal("expected error from Handler on spoofed node_id")
	}

	// End-to-end over MemHub: request gets no reply and hub records nack.
	if _, err := rig.mnLink.Request("heartbeat", "m1", spoofed, 30*time.Millisecond); err == nil {
		t.Fatal("expected request to fail on spoofed node_id")
	}
	if rig.hub.Nacks() == 0 {
		t.Errorf("expected MemHub nack for spoofed node_id, got 0")
	}
	if snap := tr.Snapshot(); len(snap) != 0 {
		t.Errorf("spoofed beat must not be recorded, snapshot = %+v", snap)
	}
}

func TestTrackerRunCallsCheckEveryThirdInterval(t *testing.T) {
	start := time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC)
	clk := newFakeClock(start)
	w := openTestLedger(t)

	var knownCalls atomic.Int32
	tr := NewTracker(TrackerConfig{
		Interval: 30 * time.Millisecond,
		Missed:   3,
		Appender: w,
		Now:      clk.Now,
		Known: func(context.Context) ([]string, error) {
			knownCalls.Add(1)
			return []string{"m1"}, nil
		},
	})

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		tr.Run(ctx)
	}()

	deadline := time.Now().Add(time.Second)
	for knownCalls.Load() < 3 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	clk.Advance(90 * time.Millisecond)

	deadline = time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		if st, ok := tr.State("m1"); ok && st.State == StateUnhealthy {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	<-done

	if st, ok := tr.State("m1"); !ok || st.State != StateUnhealthy {
		t.Fatalf("expected m1 unhealthy from Tracker.Run, got %+v (ok=%v)", st, ok)
	}
	if evs := readHealthEvents(t, w); len(evs) != 1 {
		t.Fatalf("expected 1 unhealthy event, got %d", len(evs))
	}
}

func TestTrackerKnownRecoveryMultiNodeAndErrors(t *testing.T) {
	ctx := context.Background()
	start := time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC)
	clk := newFakeClock(start)
	rig := newTestRig(t, clk)
	w := openTestLedger(t)

	// Add second minion m2 with its own Ed25519 key on the same MemHub.
	m2Pub, m2Key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pins := func() envelope.Pins {
		return envelope.Pins{
			Realm:    "realm-1",
			MinEpoch: 1,
			Senders: map[string]ed25519.PublicKey{
				"overlord": rig.realmPub,
				"m1":       rig.nodePub,
				"m2":       m2Pub,
			},
		}
	}
	epoch := func() int64 { return 1 }

	ovLink, err := fleet.NewLink(fleet.Config{
		Transport: rig.hub.Client("overlord"),
		Sealer:    fleet.KeySealer(rig.realmKey),
		NodeID:    "overlord",
		Realm:     "realm-1",
		Epoch:     epoch,
		Pins:      pins,
		Now:       clk.Now,
	})
	if err != nil {
		t.Fatal(err)
	}
	m2Link, err := fleet.NewLink(fleet.Config{
		Transport: rig.hub.Client("m2"),
		Sealer:    fleet.KeySealer(m2Key),
		NodeID:    "m2",
		Realm:     "realm-1",
		Epoch:     epoch,
		Pins:      pins,
		Now:       clk.Now,
	})
	if err != nil {
		t.Fatal(err)
	}

	tr := NewTracker(TrackerConfig{
		Link:     ovLink,
		Appender: w,
		Now:      clk.Now,
		Known:    func(context.Context) ([]string, error) { return []string{"m1", "m2"}, nil },
		Lease:    func() Lease { return Lease{Realm: "realm-1", Epoch: 1, Until: clk.Now().Add(90 * time.Second)} },
	})
	if err := ovLink.OnKind("heartbeat", tr.Handler()); err != nil {
		t.Fatal(err)
	}
	sub, err := ovLink.Listen("trellis.v1.m.*.evt.heartbeat")
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Unsubscribe()

	// m1 sends a non-request heartbeat (Send without Reply subject); m2 stays silent.
	if err := rig.mnLink.Send("heartbeat", beatPayload{
		NodeID: "m1", CoreVersion: "0.6.0", AuxVersion: "", TS: clk.Now().Format(time.RFC3339Nano),
	}); err != nil {
		t.Fatal(err)
	}

	// Advance 45s: m1 also misses 3 intervals and m2 never beat -> both become unhealthy.
	clk.Advance(45 * time.Second)
	if err := tr.Check(ctx); err != nil {
		t.Fatal(err)
	}
	if evs := readHealthEvents(t, w); len(evs) != 2 {
		t.Fatalf("expected 2 unhealthy events, got %d: %v", len(evs), evs)
	}

	// m2 sends its first beat now -> recovers from unhealthy -> healthy event appended.
	s2, err := NewSender(SenderConfig{Link: m2Link, NodeID: "m2", Now: clk.Now})
	if err != nil {
		t.Fatal(err)
	}
	if err := s2.SendOnce(); err != nil {
		t.Fatalf("m2 SendOnce: %v", err)
	}
	evs := readHealthEvents(t, w)
	if len(evs) != 3 || evs[2]["node_id"] != "m2" || evs[2]["state"] != StateHealthy {
		t.Fatalf("expected m2 recovery event, got %v", evs)
	}

	// Known error is returned by Check.
	wantErr := errors.New("registry down")
	errTracker := NewTracker(TrackerConfig{
		Known: func(context.Context) ([]string, error) { return nil, wantErr },
		Now:   clk.Now,
	})
	if err := errTracker.Check(ctx); !errors.Is(err, wantErr) {
		t.Fatalf("Check err = %v, want %v", err, wantErr)
	}

	// Nil Appender fails cleanly on state transition without flipping state.
	noApp := NewTracker(TrackerConfig{
		Known: func(context.Context) ([]string, error) { return []string{"m1"}, nil },
		Now:   clk.Now,
	})
	clk.Advance(45 * time.Second)
	if err := noApp.Check(ctx); err == nil {
		t.Fatal("expected error when Appender is nil on state change")
	}
	if st, ok := noApp.State("m1"); !ok || st.State != StateHealthy {
		t.Fatalf("state should remain healthy when append fails, got %+v (ok=%v)", st, ok)
	}
}
