package fleetd

import (
	"slices"
	"sync"

	"github.com/nats-io/nats.go"
)

// natsHooks hands the live NATS connection to other services (the live pane channel, spec 008 design 10):
// the overlord's in-process connection once at start, a minion's session connection on every link up and nil
// when the session drops. Without it the live service never had a bus ("live: link down", e2e008 S04-S06).
type natsHooks struct {
	mu    sync.Mutex
	cur   *nats.Conn
	hooks []func(*nats.Conn)
}

func (r *Runtime) natsH() *natsHooks { return &r.nh }

// OnNATS registers f; it is called at once with the current connection when one is up, then on every change.
func (r *Runtime) OnNATS(f func(*nats.Conn)) {
	h := r.natsH()
	h.mu.Lock()
	h.hooks = append(h.hooks, f)
	cur := h.cur
	h.mu.Unlock()
	if cur != nil {
		f(cur)
	}
}

func (r *Runtime) setNATS(nc *nats.Conn) {
	h := r.natsH()
	h.mu.Lock()
	h.cur = nc
	hooks := slices.Clone(h.hooks)
	h.mu.Unlock()
	for _, f := range hooks {
		f(nc)
	}
}
