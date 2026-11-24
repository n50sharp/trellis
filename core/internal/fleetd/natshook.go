package fleetd

import (
	"crypto/ed25519"
	"slices"
	"sync"

	"github.com/nats-io/nats.go"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/realm"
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

// LiveNode is the fleet identity the live channel signs and subscribes with: a minion's fleet node id and node
// key ("" and nil on the overlord, which signs with the realm key). The core's ledger node id is a different
// name, so live subjects built from it never met the overlord's (e2e008: "nats: no responders").
func (r *Runtime) LiveNode() (string, ed25519.PrivateKey) {
	if r.cfg.Role == realm.RoleOverlord {
		return "", nil
	}
	return r.selfIDStr(), r.nodeKey()
}

// LivePins are the sender keys live messages are verified against: on the overlord every active minion's keys
// (frames and overlays come from minions), on a minion the pinned realm.
func (r *Runtime) LivePins() envelope.Pins {
	if r.cfg.Role == realm.RoleOverlord {
		return r.overlordPins()
	}
	return r.minionPins()
}
