package fleetd

// T083 large objects over the signed link (specs/007-m2-join-and-trust/spec.md design decision 10,
// scenario 8, story E12-S07): obj.chunk/obj.done on the overlord's durable command stream, obj.up.chunk/
// obj.up.done through the minion's outbox; the receiver assembles with fleetobj and delivers obj.ready.

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"slices"

	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/fleetobj"
	"trellis.dev/core/internal/realm"
)

// Peer rejection reasons of object transfer (spec 007 scenarios 4 and 8).
const (
	ReasonOutOfScope = "out_of_scope"
	ReasonBadHash    = "bad_hash"
)

func objKinds(overlordSends bool) (chunk, done string) {
	if overlordSends {
		return "obj.chunk", "obj.done"
	}
	return "obj.up.chunk", "obj.up.done"
}

// SendObject is fleet.send_object: blob ref from Config.Blobs in 128 KiB obj.chunk messages, then obj.done.
// The overlord sends to node to only when it holds scope work; a minion ignores to.
func (r *Runtime) SendObject(ctx context.Context, to string, ref blob.Hash) (fleetobj.Manifest, error) {
	ov := r.ov != nil
	kc, kd := objKinds(ov)
	if _, err := r.checkSend("admin", SendParams{Kind: kc}); err != nil {
		return fleetobj.Manifest{}, err
	}
	if r.cfg.Blobs == nil {
		return fleetobj.Manifest{}, errs.New(errs.EUnavailable, "fleetd: no blob store")
	}
	send := func(kind string, p any) error {
		_, err := r.Link().Queue(r.outbox, kind, p)
		return err
	}
	if ov {
		if err := r.workScope(ctx, to, kc); err != nil {
			return fleetobj.Manifest{}, err
		}
		if err := r.ensureNode(ctx, to); err != nil {
			return fleetobj.Manifest{}, err
		}
		send = func(kind string, p any) error { return r.Link().SendTo(kind, to, p) }
	}
	m, err := fleetobj.Split(r.cfg.Blobs, ref, fleetobj.ChunkSize, r.cfg.MaxObjectBytes,
		func(c fleetobj.Chunk) error { return send(kc, c) })
	if err == nil {
		err = send(kd, m)
	}
	if !ov {
		select {
		case r.kick <- struct{}{}:
		default:
		}
	}
	return m, err
}

// workScope refuses node id without scope work with peer_rejected {out_of_scope}.
func (r *Runtime) workScope(ctx context.Context, id, kind string) error {
	n, err := r.reg.GetByID(ctx, id)
	if err == nil && slices.Contains(n.Scopes, "work") {
		return nil
	}
	r.rejected(&fleet.Rejection{Reason: ReasonOutOfScope, Sender: id, Kind: kind, Detail: "node lacks scope work"})
	return errs.New(errs.EForbidden, "fleetd: node "+id+" lacks scope work")
}

func (r *Runtime) assembler() (*fleetobj.Assembler, error) {
	r.ext.asmOnce.Do(func() {
		if r.cfg.Blobs != nil {
			r.ext.asm, r.ext.asmErr = fleetobj.Open(r.cfg.StateDir, r.cfg.Blobs)
		}
		if r.ext.asm != nil {
			r.ext.asm.Max = r.cfg.MaxObjectBytes
		}
	})
	return r.ext.asm, r.ext.asmErr
}

// objHandlers registers the receive side of the role (idempotent; no blob store, no objects).
func (r *Runtime) objHandlers(role realm.Role) error {
	asm, err := r.assembler()
	if asm == nil {
		return err
	}
	kc, kd := objKinds(role == realm.RoleMinion)
	accept := func(env envelope.Envelope, m fleet.Msg, out any) bool {
		if role == realm.RoleOverlord && r.workScope(context.Background(), m.From, env.Kind) != nil {
			return false
		}
		return json.Unmarshal(env.Payload, out) == nil
	}
	r.OnKind(kc, func(env envelope.Envelope, m fleet.Msg) error {
		var c fleetobj.Chunk
		if !accept(env, m, &c) {
			return nil
		}
		return retryable(asm.Add(c))
	})
	r.OnKind(kd, func(env envelope.Envelope, m fleet.Msg) error {
		var man fleetobj.Manifest
		if !accept(env, m, &man) {
			return nil
		}
		ref, err := asm.Done(man)
		var e *errs.Error
		if errors.As(err, &e) && e.Code == errs.E_BAD_SIGNATURE {
			r.rejected(&fleet.Rejection{Reason: ReasonBadHash, Sender: cmp.Or(m.From, env.Sender), Kind: env.Kind,
				MsgID: env.MsgID, Realm: env.Realm, Epoch: env.Epoch, Detail: string(man.Ref)})
			return nil
		}
		if err != nil {
			return err // a chunk still missing: redelivered later
		}
		r.deliverLocal("obj.ready", map[string]any{"ref": ref, "from": cmp.Or(m.From, env.Sender), "size": man.Size})
		return nil
	})
	return nil
}

// retryable keeps an I/O error for redelivery and acks a malformed chunk.
func retryable(err error) error {
	var e *errs.Error
	if errors.As(err, &e) && e.Code == errs.E_BAD_REQUEST {
		return nil
	}
	return err
}

// deliverLocal hands a LOCAL kind to fleet.subscribe (never on the wire).
func (r *Runtime) deliverLocal(kind string, payload any) {
	env, err := r.Link().Seal(kind, payload, "")
	if err != nil {
		r.cfg.Logf("fleetd: %s: %v", kind, err)
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, ch := range r.subs {
		select {
		case ch <- Delivery{Subject: "local." + kind, Envelope: env}:
		default:
		}
	}
}
