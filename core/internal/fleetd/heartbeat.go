package fleetd

// T069 heartbeat plug (specs/006-m2-the-fleet/spec.md scenario 10 and design decision 7;
// architecture K10, K12): the minion runs heartbeat.Sender under its session ctx, the overlord a
// heartbeat.Tracker whose Snapshot is the health section of fleet.status. Beats go straight over
// the link (Link.Request on a core NATS subject), never through the outbox or a JetStream stream.

import (
	"context"
	"strings"
	"time"

	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/heartbeat"
	"trellis.dev/core/internal/natsx"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
)

// HeartbeatMissed is the number of missed intervals after which a node is unhealthy.
const HeartbeatMissed = 3

// Heartbeats returns the HeartbeatHook that runs the core heartbeat. info reports the minion's
// versions, restarts and probation (nil = zero Info); now is the clock (nil = time.Now).
func Heartbeats(info func() heartbeat.Info, now func() time.Time) HeartbeatHook {
	if now == nil {
		now = time.Now
	}
	return func(ctx context.Context, r *Runtime, role realm.Role) {
		iv := time.Duration(r.cfg.HeartbeatS) * time.Second
		r.ext.mu.Lock()
		r.ext.clock = now // the lease watchdog (orphan.go) runs on the heartbeat clock
		r.ext.mu.Unlock()
		if err := r.objHandlers(role); err != nil { // before any consumer starts, so no redelivered chunk is lost
			r.cfg.Logf("fleetd: objects: %v", err)
		}
		if role == realm.RoleOverlord {
			tr := heartbeat.NewTracker(heartbeat.TrackerConfig{Link: r.Link(), Interval: iv, Missed: HeartbeatMissed,
				Appender: r.cfg.Ledger, Lease: func() heartbeat.Lease { return r.lease(now()) },
				Known: r.activeNodes, Now: now})
			r.tracker.Store(tr)
			r.OnKind("heartbeat", tr.Handler())
			if _, err := r.Link().Listen(natsx.EvtSubject("*", "heartbeat")); err != nil {
				r.cfg.Logf("fleetd: heartbeat: %v", err)
			}
			r.goRun(ctx, tr.Run)
			return
		}
		id, _ := r.selfID.Load().(string)
		s, err := heartbeat.NewSender(heartbeat.SenderConfig{Link: r.Link(), NodeID: id, Interval: iv, Info: info, Now: now,
			OnReply: func(l heartbeat.Lease) { r.leasep.Store(&l); r.onLease(l, now()) }})
		if err != nil {
			r.cfg.Logf("fleetd: heartbeat: %v", err)
			return
		}
		r.goRun(ctx, s.Run)
	}
}

// evtSubjects are the subjects of node id's durable EVT stream: every .evt. kind but heartbeat,
// which is a live request (a stored beat would answer the sender with a PubAck, not a lease).
func evtSubjects(id string) []string {
	k := fleet.DefaultKinds()
	var subs []string
	for _, name := range k.Names() {
		if s, err := k.SubjectFor(name, id); err == nil && name != "heartbeat" && strings.Contains(s, ".evt.") {
			subs = append(subs, s)
		}
	}
	return subs
}

func (r *Runtime) goRun(ctx context.Context, f func(context.Context)) {
	r.wg.Add(1)
	go func() { defer r.wg.Done(); f(ctx) }()
}

// lease is the realm lease of heartbeat.reply: valid for lease_s while this overlord is active (spec 007
// design decision 11; sprint 6 used Missed intervals).
func (r *Runtime) lease(now time.Time) heartbeat.Lease {
	rs := r.RealmStatus()
	l := heartbeat.Lease{Realm: rs.RealmID, Epoch: rs.Epoch}
	if rs.State == string(realm.StateActive) {
		l.Until = now.Add(time.Duration(r.cfg.LeaseS) * time.Second).UTC()
	}
	return l
}

// activeNodes lists the registry's active node ids for the tracker.
func (r *Runtime) activeNodes(ctx context.Context) ([]string, error) {
	nodes, err := r.reg.List(ctx)
	var ids []string
	for _, n := range nodes {
		if n.State == registry.StateActive {
			ids = append(ids, n.NodeID)
		}
	}
	return ids, err
}
