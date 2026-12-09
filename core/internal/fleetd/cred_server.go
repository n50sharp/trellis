package fleetd

// Overlord credential renewal and node key rotation over the channel (T081): specs/007-m2-join-and-trust
// design decisions 7 and 8, scenarios 5 and 6.

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"sync"
	"time"

	"trellis.dev/core/internal/cred"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/nousauth"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/vault"
)

// KeyGrace is how long a rotated-out node key stays valid (design decision 8).
const KeyGrace = 10 * time.Minute

// activeSender returns the registry row of a core-origin message's sender, active only.
func (r *Runtime) activeSender(env envelope.Envelope) (registry.Node, bool) {
	n, err := r.reg.GetByID(context.Background(), env.Sender)
	return n, err == nil && n.State == registry.StateActive && env.Origin == envelope.OriginCore
}

func withStamp(p map[string]any) map[string]any {
	p["ts"] = time.Now().UTC().Format(time.RFC3339)
	return p
}

// onCredRenew answers cred.renew (sealed by the node key) with a fresh credential while the node is active. A
// request carrying nous_have is a Nous wait instead (onNousWait).
func (r *Runtime) onCredRenew(env envelope.Envelope, m fleet.Msg) error {
	var rq struct {
		NousHave *string `json:"nous_have"`
	}
	if json.Unmarshal(env.Payload, &rq) == nil && rq.NousHave != nil {
		return r.onNousWait(env, m, *rq.NousHave)
	}
	reply := map[string]any{"ok": false, "reason": errs.EForbidden}
	if n, ok := r.activeSender(env); ok {
		if c, err := r.issueCred(n); err != nil {
			reply["reason"] = errs.EInternal
		} else {
			r.ovd.srv.ExtendCred(n.NodeID, c.Expires)
			reply = map[string]any{"ok": true, "credential": c}
		}
	}
	return r.Link().Reply(env, m, "cred.renew.reply", withStamp(reply))
}

// Nous token push (v1.1.0 card N1e, R190; docs/78-v110-design.md section 6). Only the overlord holds and refreshes
// the Nous sign-in (refresh tokens are single use). A minion keeps one cred.renew request with nous_have open; the
// overlord answers it at once with its current access token and expiry when the minion's differs (nous_have "" when
// joining or back), else when the next refresh or sign-in lands (nousauth.WaitNewer), else empty after NousHold. The
// token travels only in this request reply: a new pushed kind would be fanned out to fleet.subscribe (the aux) by
// attach. The refresh token never leaves: nousauth.Pushed has no field for it.

// NousHold is how long the overlord holds a minion's Nous wait before answering without a token.
const NousHold = 4 * time.Minute

var (
	nousVaults sync.Map // *Runtime -> *vault.Vault: the Nous secrets (tests give each runtime its own)
	nousCtxs   sync.Map // *Runtime -> context.Context, cancelled when the runtime closes
)

// nousVault is the vault that holds this core's Nous secrets: the provider vault trellisd serve wires in.
func (r *Runtime) nousVault() *vault.Vault {
	if v, ok := nousVaults.Load(r); ok {
		return v.(*vault.Vault)
	}
	if b := providerBackend.Load(); b != nil {
		return b.Vault
	}
	return nil
}

// nousCtx lives as long as the runtime, so held waits and the minion's expiry watch end at Close.
func (r *Runtime) nousCtx() context.Context {
	if c, ok := nousCtxs.Load(r); ok {
		return c.(context.Context)
	}
	ctx, cancel := context.WithCancel(context.Background())
	if c, loaded := nousCtxs.LoadOrStore(r, ctx); loaded {
		cancel()
		return c.(context.Context)
	}
	r.onClose(func() { cancel(); nousCtxs.Delete(r) })
	return ctx
}

// onNousWait answers a minion's Nous wait from its own goroutine (the link's delivery never blocks on it).
func (r *Runtime) onNousWait(env envelope.Envelope, m fleet.Msg, have string) error {
	if _, ok := r.activeSender(env); !ok {
		return r.Link().Reply(env, m, "cred.renew.reply", withStamp(map[string]any{"ok": false, "reason": errs.EForbidden}))
	}
	ctx := r.nousCtx()
	go func() {
		v := r.nousVault()
		var p nousauth.Pushed
		var got bool
		if have == "" {
			p, got = nousauth.Current(v)
		} else {
			t, _ := time.Parse(time.RFC3339, have) // unreadable: the zero time, so any token counts as newer
			p, got = nousauth.WaitNewer(ctx, v, t, NousHold)
		}
		if ctx.Err() != nil {
			return
		}
		reply := map[string]any{"ok": true}
		if _, ok := r.activeSender(env); !ok { // removed or revoked while waiting
			reply = map[string]any{"ok": false, "reason": errs.EForbidden}
		} else if got {
			n := map[string]any{"access_token": p.AccessToken}
			if !p.ExpiresAt.IsZero() {
				n["expires_at"] = p.ExpiresAt.UTC().Format(time.RFC3339)
			}
			reply["nous"] = n
		}
		if l := r.Link(); l != nil {
			if err := l.Reply(env, m, "cred.renew.reply", withStamp(reply)); err != nil {
				r.cfg.Logf("fleetd: nous push to %s: %v", env.Sender, err)
			}
		}
	}()
	return nil
}

// onKeyRotate handles key.rotate: sealed by the registered (old) key, proven by the new one; the old key
// stays in the sender key set for KeyGrace.
func (r *Runtime) onKeyRotate(env envelope.Envelope, m fleet.Msg) error {
	ctx := context.Background()
	fail := func(code string) error {
		return r.Link().Reply(env, m, "key.rotate.reply", withStamp(map[string]any{"ok": false, "reason": code}))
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
	return r.Link().Reply(env, m, "key.rotate.reply", withStamp(map[string]any{"ok": true, "grace_until": grace}))
}
