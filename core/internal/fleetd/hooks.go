package fleetd

// T083 (specs/007-m2-join-and-trust/spec.md design decisions 10 and 11, scenarios 8 and 9;
// architecture 8.6 "Lease and orphan mode"): sprint-7 state of both roles.

import (
	"context"
	"sync"
	"time"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/fleetobj"
	"trellis.dev/core/internal/realm"
)

type extState struct {
	mu        sync.Mutex
	clock     func() time.Time // the watchdog clock; Heartbeats sets the hook's clock
	start     time.Time
	lastValid time.Time // last valid lease, or start
	until     time.Time // end of the last valid lease
	orphan    bool
	since     time.Time // orphan since
	asmOnce   sync.Once
	asm       *fleetobj.Assembler
	asmErr    error
}

func (r *Runtime) now() time.Time {
	r.ext.mu.Lock()
	c := r.ext.clock
	r.ext.mu.Unlock()
	if c == nil {
		return time.Now()
	}
	return c()
}

// startExtras runs at the end of Start: object receive handlers for both roles, the lease watchdog on a minion.
func (r *Runtime) startExtras(ctx context.Context, role realm.Role) error {
	now := r.now()
	r.ext.mu.Lock()
	r.ext.start = now
	if r.ext.lastValid.IsZero() {
		r.ext.lastValid = now
	}
	r.ext.mu.Unlock()
	if err := r.objHandlers(role); err != nil {
		return err
	}
	if role == realm.RoleMinion {
		r.goRun(ctx, r.watchLease)
	}
	return nil
}

// fillStatus adds lease_expires, orphan and degraded[] (lease while orphaned, policy in no-bundle mode).
func (r *Runtime) fillStatus(st *Status) {
	r.ext.mu.Lock()
	defer r.ext.mu.Unlock()
	st.LeaseExpires, st.Orphan = r.ext.until, r.ext.orphan
	if r.ext.orphan {
		st.Degraded = append(st.Degraded, r.leaseHealth())
	}
	if why := r.NotConnectedReason(); why != "" {
		st.NotConnected = why
		st.Degraded = append(st.Degraded, audit.Health{What: "overlord", Since: stamp(r.ext.start), Detail: why})
	}
	if r.cfg.PolicySource == "none" {
		st.Degraded = append(st.Degraded, audit.Health{What: "policy", Since: stamp(r.ext.start),
			Detail: "no policy bundle: built-in safe set in force"})
	}
}

func stamp(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }
