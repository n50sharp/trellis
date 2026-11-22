package fleetd

import (
	"context"
	"errors"
	"testing"
	"time"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/heartbeat"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/tailnet"
)

// T083 (spec 007 decision 11, scenario 9): lease of lease_s; with no valid lease for 2 x lease_s the
// minion is orphaned (exactly one degraded), the next valid lease recovers it (exactly one recovered);
// a foreign-realm, lower-epoch or expired lease does not count; fleet.status shows it all.
func TestOrphanEnterRecover(t *testing.T) {
	clk := &fakeClock{t: time.Date(2026, 11, 22, 10, 0, 0, 0, time.UTC)}
	mod := func(c *Config) {
		c.Heartbeat, c.LeaseS, c.PolicySource = Heartbeats(nil, clk.Now), 10, "none"
		rec, err := audit.NewRecorder(c.Ledger.(*ledger.Writer))
		if err != nil {
			t.Fatal(err)
		}
		c.Recorder = rec
	}
	ov, mn := fleetPair(t, tailnet.NewFakeNet(), mod)
	ctx := context.Background()
	waitFor(t, "lease", func() bool { st, _ := mn.rt.Status(ctx); return !st.LeaseExpires.IsZero() })
	st, _ := mn.rt.Status(ctx)
	if !st.LeaseExpires.Equal(clk.Now().Add(10*time.Second)) || st.Orphan || len(st.Degraded) != 1 || st.Degraded[0].What != "policy" {
		t.Fatalf("status before orphan %+v", st)
	}
	realmID := ov.rt.ident.RealmID()

	ov.stop()
	clk.add(19 * time.Second)
	mn.rt.leaseTick(clk.Now())
	if mn.rt.Orphan() || mn.rt.DegradedErr() != nil || mn.count(t, events.KindDegraded) != 0 {
		t.Fatal("orphaned before 2 x lease_s")
	}
	clk.add(time.Second)
	mn.rt.leaseTick(clk.Now())
	clk.add(5 * time.Second)
	mn.rt.leaseTick(clk.Now())
	if !mn.rt.Orphan() || mn.count(t, events.KindDegraded) != 1 {
		t.Fatalf("orphan %v, degraded %d, want one", mn.rt.Orphan(), mn.count(t, events.KindDegraded))
	}
	var e *errs.Error
	if err := mn.rt.DegradedErr(); !errors.As(err, &e) || e.Code != errs.E_DEGRADED {
		t.Fatalf("DegradedErr %v", err)
	}
	st, _ = mn.rt.Status(ctx)
	if !st.Orphan || len(st.Degraded) != 2 || st.Degraded[0].What != "lease" || st.Degraded[0].Since == "" || st.Degraded[1].What != "policy" {
		t.Fatalf("orphan status %+v", st)
	}

	now := clk.Now()
	for _, l := range []heartbeat.Lease{
		{Realm: "r-foreign", Epoch: 1, Until: now.Add(time.Hour)},
		{Realm: realmID, Epoch: 0, Until: now.Add(time.Hour)},
		{Realm: realmID, Epoch: 1, Until: now.Add(-time.Second)},
	} {
		mn.rt.onLease(l, now)
		if !mn.rt.Orphan() {
			t.Fatalf("lease %+v ended orphan mode", l)
		}
	}

	if err := ov.start(t, realm.RoleOverlord, mod); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "recovered", func() bool { return mn.count(t, events.KindRecovered) == 1 })
	mn.rt.leaseTick(clk.Now())
	if mn.rt.Orphan() || mn.rt.DegradedErr() != nil || mn.count(t, events.KindDegraded) != 1 || mn.count(t, events.KindRecovered) != 1 {
		t.Fatal("not recovered exactly once")
	}
	if st, _ = mn.rt.Status(ctx); st.Orphan || len(st.Degraded) != 1 {
		t.Fatalf("status after recovery %+v", st)
	}
}
