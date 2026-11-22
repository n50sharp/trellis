package fleetd

import (
	"context"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/heartbeat"
	"trellis.dev/core/internal/tailnet"
)

type fakeClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *fakeClock) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *fakeClock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

// T069: minion beats reach the overlord tracker; a stopped minion yields exactly one
// node_health unhealthy after 3 intervals, a restart exactly one healthy; fleet.status shows it.
func TestHeartbeatTrackerHealth(t *testing.T) {
	clk := &fakeClock{t: time.Date(2026, 11, 22, 10, 0, 0, 0, time.UTC)}
	info := func() heartbeat.Info { return heartbeat.Info{CoreVersion: "c1", AuxVersion: "a1", Restarts: 2} }
	mod := func(c *Config) { c.Heartbeat = Heartbeats(info, clk.Now) }
	ov, mn := fleetPair(t, tailnet.NewFakeNet(), mod)
	ctx := context.Background()
	id := selfID(mn)
	tr := ov.rt.tracker.Load()
	if tr == nil {
		t.Fatal("overlord has no tracker")
	}
	waitFor(t, "first beat", func() bool { st, ok := tr.State(id); return ok && !st.LastSeen.IsZero() })
	st, err := ov.rt.Status(ctx)
	if err != nil || len(st.Health) != 1 || st.Health[0].NodeID != id || st.Health[0].State != "healthy" ||
		st.Health[0].Info.CoreVersion != "c1" || st.Health[0].Info.AuxVersion != "a1" || st.Health[0].Info.Restarts != 2 {
		t.Fatalf("fleet.status health %+v %v", st.Health, err)
	}
	// The beat is a live request answered by the tracker: no JetStream PubAck reaches the sender.
	waitFor(t, "lease", func() bool { return mn.rt.leasep.Load() != nil })
	if l := mn.rt.leasep.Load(); l.Realm != ov.rt.ident.RealmID() || !l.Until.Equal(clk.Now().Add(time.Duration(ov.rt.cfg.LeaseS)*time.Second)) {
		t.Fatalf("lease %+v", l)
	}
	if ms, _ := mn.rt.Status(ctx); len(ms.Rejected) != 0 {
		t.Fatalf("minion rejected the heartbeat reply: %v", ms.Rejected)
	}

	mn.stop()
	clk.add(44 * time.Second)
	_ = tr.Check(ctx)
	if n := ov.count(t, "node_health"); n != 0 {
		t.Fatalf("node_health before 3 intervals: %d", n)
	}
	clk.add(2 * time.Second)
	_ = tr.Check(ctx)
	_ = tr.Check(ctx)
	if n := ov.count(t, "node_health"); n != 1 {
		t.Fatalf("node_health after 3 missed: %d, want 1", n)
	}
	if st, _ := ov.rt.Status(ctx); len(st.Health) != 1 || st.Health[0].State != "unhealthy" || st.Health[0].Missed < 3 {
		t.Fatalf("fleet.status health %+v", st.Health)
	}

	if err := mn.start(t, "minion", mod); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "recovered", func() bool { s, _ := tr.State(id); return s.State == "healthy" })
	_ = tr.Check(ctx)
	if n := ov.count(t, "node_health"); n != 2 {
		t.Fatalf("node_health after restart: %d, want 2", n)
	}
	if ms, _ := mn.rt.Status(ctx); ms.Health != nil {
		t.Fatalf("minion status carries health: %+v", ms.Health)
	}
}
