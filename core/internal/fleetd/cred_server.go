package fleetd

// Overlord credential renewal and node key rotation over the channel (T081): specs/007-m2-join-and-trust
// design decisions 7 and 8, scenarios 5 and 6.

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"time"

	"trellis.dev/core/internal/cred"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/registry"
)

// KeyGrace is how long a rotated-out node key stays valid (design decision 8).
const KeyGrace = 10 * time.Minute

func (r *Runtime) registerCredHandlers() {
	r.OnKind("cred.renew", r.onCredRenew)
	r.OnKind("key.rotate", r.onKeyRotate)
}

// activeSender returns the registry row of a core-origin message's sender, active only.
func (r *Runtime) activeSender(env envelope.Envelope) (registry.Node, bool) {
	n, err := r.reg.GetByID(context.Background(), env.Sender)
	return n, err == nil && n.State == registry.StateActive && env.Origin == envelope.OriginCore
}

func stamp(p map[string]any) map[string]any {
	p["ts"] = time.Now().UTC().Format(time.RFC3339)
	return p
}

// onCredRenew answers cred.renew (sealed by the node key) with a fresh credential while the node is active.
func (r *Runtime) onCredRenew(env envelope.Envelope, m fleet.Msg) error {
	reply := map[string]any{"ok": false, "reason": errs.EForbidden}
	if n, ok := r.activeSender(env); ok {
		if c, err := r.issueCred(n); err != nil {
			reply["reason"] = errs.EInternal
		} else {
			reply = map[string]any{"ok": true, "credential": c}
		}
	}
	return r.Link().Reply(env, m, "cred.renew.reply", stamp(reply))
}

// onKeyRotate handles key.rotate: sealed by the registered (old) key, proven by the new one; the old key
// stays in the sender key set for KeyGrace.
func (r *Runtime) onKeyRotate(env envelope.Envelope, m fleet.Msg) error {
	ctx := context.Background()
	fail := func(code string) error {
		return r.Link().Reply(env, m, "key.rotate.reply", stamp(map[string]any{"ok": false, "reason": code}))
	}
	n, ok := r.activeSender(env)
	var rq cred.RotationRequest
	if !ok || json.Unmarshal(env.Payload, &rq) != nil || rq.OldPub != n.NodePub {
		return fail(errs.EForbidden)
	}
	rq.NodeID = n.NodeID
	oldPub, _ := hex.DecodeString(rq.OldPub)
	pins := defaultPins(envelope.Pins{Realm: r.ident.RealmID(), Senders: map[string]ed25519.PublicKey{n.NodeID: oldPub}})
	if _, err := envelope.Open(m.Data, pins, time.Now()); err != nil {
		return fail(errs.EBadSignature) // sealed by a key other than the registered one
	}
	if err := cred.VerifyRotation(rq, time.Now()); err != nil {
		return fail(errs.EBadSignature)
	}
	if err := r.reg.RotateKey(ctx, n.NodeID, rq.NewPub, KeyGrace); err != nil {
		return fail(errs.EInternal)
	}
	r.syncNodes(ctx)
	grace := time.Now().Add(KeyGrace).UTC().Format(time.RFC3339)
	r.appendEvent(events.KindKeyRotated, map[string]any{"node_id": n.NodeID, "old_pub": rq.OldPub, "new_pub": rq.NewPub, "grace_until": grace})
	return r.Link().Reply(env, m, "key.rotate.reply", stamp(map[string]any{"ok": true, "grace_until": grace}))
}
