package fleetd

// T083 orphan mode (specs/007-m2-join-and-trust/spec.md design decision 11, scenario 9, story E26-S01;
// architecture 8.6): a minion with no valid lease (its pin's realm, epoch >= the highest seen, until in the
// future) for 2 x lease_s since the last valid lease or since start is orphaned.

import (
	"context"
	"time"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/heartbeat"
)

// Orphan reports whether this minion is in orphan mode.
func (r *Runtime) Orphan() bool {
	r.ext.mu.Lock()
	defer r.ext.mu.Unlock()
	return r.ext.orphan
}

// DegradedErr is E_DEGRADED while orphaned (the broker runs no escalation then), nil otherwise.
func (r *Runtime) DegradedErr() error {
	if r.Orphan() {
		return errs.New(errs.EDegraded, "fleetd: orphan mode: no valid overlord lease")
	}
	return nil
}

func (r *Runtime) watchLease(ctx context.Context) {
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			r.leaseTick(r.now())
		}
	}
}

// leaseTick enters orphan mode once no valid lease came for 2 x lease_s.
func (r *Runtime) leaseTick(now time.Time) {
	r.ext.mu.Lock()
	enter := !r.ext.orphan && now.Sub(r.ext.lastValid) >= 2*time.Duration(r.cfg.LeaseS)*time.Second
	if enter {
		r.ext.orphan, r.ext.since = true, now
	}
	h := r.leaseHealth()
	r.ext.mu.Unlock()
	if enter {
		r.cfg.Logf("fleetd: orphan mode: %s", h.Detail)
		r.health(true, h)
	}
}

// onLease takes a heartbeat.reply lease received at now; a valid one ends orphan mode.
func (r *Runtime) onLease(l heartbeat.Lease, now time.Time) {
	ps := r.pins.Load()
	if ps == nil || l.Realm != ps.Pin().RealmID || l.Epoch < ps.Highest() || !l.Until.After(now) {
		return
	}
	r.ext.mu.Lock()
	h, was := r.leaseHealth(), r.ext.orphan
	r.ext.lastValid, r.ext.until, r.ext.orphan = now, l.Until.UTC(), false
	r.ext.mu.Unlock()
	if was {
		h.Detail = "lease back until " + stamp(l.Until)
		r.health(false, h)
	}
}

// leaseHealth is the degraded {what: lease} entry; ext.mu is held.
func (r *Runtime) leaseHealth() audit.Health {
	return audit.Health{What: "lease", Since: stamp(r.ext.since),
		Detail: "no valid overlord lease since " + stamp(r.ext.lastValid)}
}

// health appends degraded or recovered through the audit recorder (the fleet ledger without one).
func (r *Runtime) health(degraded bool, h audit.Health) {
	kind, rec, err := events.KindRecovered, r.cfg.Recorder, error(nil)
	if degraded {
		kind = events.KindDegraded
	}
	switch {
	case rec != nil && degraded:
		_, err = rec.Degraded(context.Background(), audit.Meta{Actor: Principal}, h)
	case rec != nil:
		_, err = rec.Recovered(context.Background(), audit.Meta{Actor: Principal}, h)
	default:
		r.appendEvent(kind, map[string]any{"what": h.What, "since": h.Since, "detail": h.Detail})
	}
	if err != nil {
		r.cfg.Logf("fleetd: %s: %v", kind, err)
	}
}
