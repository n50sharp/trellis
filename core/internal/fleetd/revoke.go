package fleetd

// Overlord console acts on the running core (T081): revoke, the 15 s sweep, approve, scopes.
// specs/007-m2-join-and-trust design decisions 6, 7 and 9, scenarios 3, 4, 5 and 7.

import (
	"context"
	"slices"
	"strings"
	"time"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/join"
	"trellis.dev/core/internal/natsx"
	"trellis.dev/core/internal/registry"
)

// sweepEvery is the period of the live-connection sweep (design decision 7); tests shorten it.
var sweepEvery = 15 * time.Second

func (r *Runtime) consoleRow(ctx context.Context, id string) (registry.Node, error) {
	if r.reg == nil || r.Link() == nil {
		return registry.Node{}, errs.New(errs.EConflict, "fleetd: node commands run on a running overlord")
	}
	return r.reg.GetByID(ctx, id)
}

// revokeGrace is how long the revoke broadcast gets to reach the minion before its connection is closed.
const revokeGrace = 400 * time.Millisecond

// Revoke is node.revoke: registry revoked, revoke event, sender keys synced, a realm-signed sys.revoke,
// then every NATS client of the node closed. The broadcast goes first so the minion still hears it.
func (r *Runtime) Revoke(ctx context.Context, id, reason, by string) error {
	if _, err := r.consoleRow(ctx, id); err != nil {
		return err
	}
	if err := r.reg.SetState(ctx, id, registry.StateRevoked, reason); err != nil {
		return err
	}
	r.record(ctx, (*audit.Recorder).Revoke, audit.Membership{NodeID: id, Outcome: registry.StateRevoked, Reason: reason, By: by})
	r.syncNodes(ctx)
	err := r.Link().Broadcast("sys.revoke", withStamp(map[string]any{"node_id": id, "reason": reason}))
	// Publish returns once the server has queued the message; closing the client at once can drop it before
	// the minion reads it, and the minion would then only see a refused reconnect ("denied", not "revoked").
	time.Sleep(revokeGrace)
	r.ovd.srv.Disconnect(func(c natsx.Client) bool { return c.NodeID == id })
	return err
}

// sweep closes the NATS clients of nodes that are not active and of credentials past expiry.
func (r *Runtime) sweep(ctx context.Context) {
	r.syncNodes(ctx) // also retires rotated-out keys after their grace
	nodes, err := r.reg.List(ctx)
	if err != nil {
		return
	}
	active := map[string]bool{}
	for _, n := range nodes {
		active[n.NodeID] = n.State == registry.StateActive
	}
	now := time.Now()
	if k := r.ovd.srv.Disconnect(func(c natsx.Client) bool {
		return !active[c.NodeID] || (!c.Expires.IsZero() && now.After(c.Expires))
	}); k > 0 {
		r.cfg.Logf("fleetd: sweep closed %d NATS clients", k)
	}
}

// Approve is `trellisd node approve`: a quarantined or pending node becomes active.
func (r *Runtime) Approve(ctx context.Context, id, by string) error {
	n, err := r.consoleRow(ctx, id)
	if err != nil {
		return err
	}
	if n.State != registry.StateQuarantined && n.State != registry.StatePending {
		return errs.New(errs.EConflict, "fleetd: node "+id+" is "+n.State+", not quarantined")
	}
	if err := r.reg.SetState(ctx, id, registry.StateActive, "approved by "+by); err != nil {
		return err
	}
	r.record(ctx, (*audit.Recorder).Join, audit.Membership{NodeID: id, Outcome: join.Approve, Reason: "console", By: by})
	r.syncNodes(ctx)
	return nil
}

// SetScopes is `trellisd node scope`: registry, scope_change event, signed scope.set to the minion.
func (r *Runtime) SetScopes(ctx context.Context, id string, scopes []string, by string) error {
	if _, err := r.consoleRow(ctx, id); err != nil {
		return err
	}
	scopes = slices.Compact(slices.Sorted(slices.Values(scopes)))
	if err := r.reg.SetScopes(ctx, id, scopes); err != nil {
		return err
	}
	r.record(ctx, (*audit.Recorder).ScopeChange, audit.Membership{NodeID: id, Outcome: "set", Reason: strings.Join(scopes, ","), By: by})
	if err := r.ensureNode(ctx, id); err != nil {
		return err
	}
	return r.Link().SendTo("scope.set", id, withStamp(map[string]any{"scopes": scopes}))
}

// checkScope refuses an overlord send of a scoped kind to a node without that scope (design decision 6).
func (r *Runtime) checkScope(to, scope string) error {
	if r.ov == nil || scope == "" || scope == "none" || (to == "" && scope == "view") {
		return nil
	}
	n, err := r.reg.GetByID(context.Background(), to)
	if to != "" && err != nil {
		return err
	}
	if !slices.Contains(n.Scopes, scope) { // a broadcast (no node) of a scoped kind is refused too
		return errs.New(errs.EForbidden, "fleetd: node "+to+" lacks scope "+scope)
	}
	return nil
}

// overlordGate enforces the sender node's scopes on inbound minion messages (design decision 6).
func (r *Runtime) overlordGate(env envelope.Envelope) bool {
	if env.Sender == r.ident.SenderID() {
		return true
	}
	spec, ok := fleet.DefaultKinds().Lookup(env.Kind)
	if !ok {
		return false
	}
	if err := r.checkScope(env.Sender, spec.Scope); err != nil {
		r.rejected(&fleet.Rejection{Reason: fleet.ReasonImpostor, Sender: env.Sender, Kind: env.Kind,
			MsgID: env.MsgID, Realm: env.Realm, Epoch: env.Epoch, Detail: err.Error()})
		return false
	}
	return true
}
