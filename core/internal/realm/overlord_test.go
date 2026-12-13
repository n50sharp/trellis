package realm

import (
	"context"
	"testing"

	"trellis.dev/core/internal/errs"
)

type step struct {
	start    *bool       // call Start(force) when non-nil
	peer     *PeerStatus // call Observe(peer) when non-nil
	promote  bool        // call Promote
	want     State
	wantCode string // expected error code of this step ("" = no error)
}

func yes() *bool { b := true; return &b }
func no() *bool  { b := false; return &b }

func TestOverlordTransitions(t *testing.T) {
	const own = "OWN" // replaced by the identity's realm id
	peer := func(realm string, epoch int64, active bool) *PeerStatus {
		return &PeerStatus{NodeID: "nodekey:peer", RealmID: realm, Epoch: epoch, Active: active}
	}
	cases := []struct {
		name       string
		steps      []step
		wantEvents []string // realm_conflict "what" values in order
	}{
		{"alone starts active", []step{{start: no(), want: StateActive}}, nil},
		{"same realm active peer before start: standby", []step{
			{peer: peer(own, 1, true), want: StateStandby},
			{start: no(), want: StateStandby},
		}, []string{"standby"}},
		{"same realm inactive peer: active", []step{
			{peer: peer(own, 1, false), want: ""},
			{start: no(), want: StateActive},
		}, nil},
		{"same realm lower epoch peer: stays active", []step{
			{start: no(), want: StateActive},
			{peer: peer(own, 0, true), want: StateActive},
		}, nil},
		{"same realm active peer after start: standby", []step{
			{start: no(), want: StateActive},
			{peer: peer(own, 1, true), want: StateStandby},
		}, []string{"standby"}},
		{"foreign realm refuses start", []step{
			{peer: peer("r_FOREIGN", 1, true), want: ""},
			{start: no(), want: StateRefused, wantCode: errs.E_CONFLICT},
		}, []string{"refused"}},
		{"foreign realm forced", []step{
			{peer: peer("r_FOREIGN", 1, true), want: ""},
			{start: yes(), want: StateActive},
			{peer: peer("r_FOREIGN", 2, true), want: StateActive},
			{peer: peer("r_OTHER", 1, true), want: StateActive},
		}, []string{"forced", "forced"}},
		// A running overlord is not knocked out by a foreign-realm overlord that appears later (that peer refuses
		// to start; minions reject it by pin): it stays active and records foreign_overlord once per realm.
		{"foreign realm after start without force: stays active", []step{
			{start: no(), want: StateActive},
			{peer: peer("r_FOREIGN", 1, true), want: StateActive},
			{peer: peer("r_FOREIGN", 1, true), want: StateActive},
			{peer: peer("r_OTHER", 1, true), want: StateActive},
		}, []string{"foreign_overlord", "foreign_overlord"}},
		{"higher epoch demotes active", []step{
			{start: no(), want: StateActive},
			{peer: peer(own, 2, true), want: StateDemoted},
			{peer: peer(own, 2, true), want: StateDemoted},
		}, []string{"demoted"}},
		{"higher epoch demotes standby", []step{
			{peer: peer(own, 1, true), want: StateStandby},
			{start: no(), want: StateStandby},
			{peer: peer(own, 3, true), want: StateDemoted},
		}, []string{"standby", "demoted"}},
		{"higher epoch before start: demoted", []step{
			{peer: peer(own, 2, false), want: StateDemoted},
			{start: no(), want: StateDemoted},
		}, []string{"demoted"}},
		{"promote from standby", []step{
			{peer: peer(own, 1, true), want: StateStandby},
			{start: no(), want: StateStandby},
			{promote: true, want: StateActive},
			{peer: peer(own, 1, true), want: StateActive},
		}, []string{"standby"}},
		{"promote from demoted jumps past the peer epoch", []step{
			{start: no(), want: StateActive},
			{peer: peer(own, 5, true), want: StateDemoted},
			{promote: true, want: StateActive},
			{peer: peer(own, 5, true), want: StateActive},
		}, []string{"demoted"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			l := testLedger(t)
			id, err := CreateOnce(ctx, t.TempDir(), "n_o", l)
			if err != nil {
				t.Fatal(err)
			}
			o := NewOverlord(id, l)
			for i, s := range tc.steps {
				var got State
				var err error
				switch {
				case s.start != nil:
					got, err = o.Start(ctx, *s.start)
				case s.peer != nil:
					p := *s.peer
					if p.RealmID == own {
						p.RealmID = id.RealmID()
					}
					got, err = o.Observe(ctx, p)
				case s.promote:
					_, err = o.Promote(ctx)
					got = o.State()
				}
				if errCode(err) != s.wantCode {
					t.Fatalf("step %d: err %v, want code %q", i, err, s.wantCode)
				}
				if got != s.want || o.State() != s.want {
					t.Fatalf("step %d: state %q (State() %q), want %q", i, got, o.State(), s.want)
				}
				if o.Active() != (s.want == StateActive) {
					t.Fatalf("step %d: Active() = %v in state %q", i, o.Active(), s.want)
				}
			}
			evs := eventsOf(t, l, "realm_conflict")
			if len(evs) != len(tc.wantEvents) {
				t.Fatalf("realm_conflict events %v, want whats %v", evs, tc.wantEvents)
			}
			for i, w := range tc.wantEvents {
				if evs[i]["what"] != w || evs[i]["realm_id"] != id.RealmID() {
					t.Fatalf("event %d = %v, want what %q", i, evs[i], w)
				}
				if evs[i]["other_node"] != "nodekey:peer" {
					t.Fatalf("event %d other_node = %v", i, evs[i]["other_node"])
				}
			}
		})
	}
}

func TestPromoteBumpsAndPersistsEpoch(t *testing.T) {
	ctx := context.Background()
	l := testLedger(t)
	dir := t.TempDir()
	id, err := CreateOnce(ctx, dir, "n_o", l)
	if err != nil {
		t.Fatal(err)
	}
	o := NewOverlord(id, l)
	if _, err := o.Observe(ctx, PeerStatus{NodeID: "k", RealmID: id.RealmID(), Epoch: 1, Active: true}); err != nil {
		t.Fatal(err)
	}
	ep, err := o.Promote(ctx)
	if err != nil || ep != 2 {
		t.Fatalf("Promote = %d, %v; want 2", ep, err)
	}
	again, err := LoadIdentity(dir)
	if err != nil || again.Epoch() != 2 {
		t.Fatalf("persisted epoch = %d, %v", again.Epoch(), err)
	}
}
