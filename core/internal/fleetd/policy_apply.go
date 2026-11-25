// Spec 013: the minion side of policy.bundle.
package fleetd

import (
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/fleet"
)

// policyMinion registers the policy.bundle handler. STUB(T179): no-op until verify, swap and ack exist.
func (r *Runtime) policyMinion() {
	r.OnKind("policy.bundle", func(envelope.Envelope, fleet.Msg) error { return nil })
}
