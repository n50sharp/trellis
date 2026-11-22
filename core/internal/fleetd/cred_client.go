package fleetd

// Minion channel credential and node key rotation (card T082): specs/007-m2-join-and-trust/spec.md design
// decisions 7 and 8, scenarios 5 and 6. The credential is the NATS token when RequireCred is on and is
// renewed at half life with cred.renew; key.rotate is sealed by the old key and proven by the new one.

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"time"

	"trellis.dev/core/internal/cred"
	"trellis.dev/core/internal/errs"
)

func (r *Runtime) storeCred(c cred.Credential) {
	if err := cred.SaveCred(r.cfg.StateDir, c); err != nil {
		r.cfg.Logf("fleetd: save cred.json: %v", err)
	}
	r.mnx.cred.Store(&c)
}

// keepFresh runs once per session: it starts a due key rotation and, with RequireCred, the renewal loop.
// The returned channel closes when the session must drop (renewal refused, or the credential expired).
func (r *Runtime) keepFresh(ctx context.Context, id string) <-chan struct{} {
	if t, err := cred.KeyCreated(r.cfg.StateDir); err == nil && cred.Due(t, r.cfg.KeyRotateDays, time.Now()) {
		r.goRun(ctx, func(ctx context.Context) {
			if err := r.RotateKey(ctx); err != nil {
				r.cfg.Logf("fleetd: key rotation: %v", err)
			}
		})
	}
	if !r.cfg.RequireCred {
		return nil
	}
	drop := make(chan struct{})
	r.goRun(ctx, func(ctx context.Context) { r.renewLoop(ctx, id); close(drop) })
	return drop
}

func (r *Runtime) renewLoop(ctx context.Context, id string) {
	for wait := time.Duration(0); ; wait = r.cfg.RetryEvery {
		c := r.mnx.cred.Load()
		if c == nil || !time.Now().Before(c.Expires) {
			r.cfg.Logf("fleetd: channel credential missing or expired; dropping the session")
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(max(wait, time.Until(cred.RenewAt(*c)))):
		}
		rep, err := r.Link().Request("cred.renew", id, map[string]string{"nonce": nonce(),
			"ts": time.Now().UTC().Format(time.RFC3339), "expires": c.Expires.UTC().Format(time.RFC3339)}, 10*time.Second)
		var p struct {
			OK         bool             `json:"ok"`
			Reason     string           `json:"reason"`
			Credential *cred.Credential `json:"credential"`
		}
		if err == nil {
			err = json.Unmarshal(rep.Payload, &p)
		}
		switch {
		case err == nil && p.OK && p.Credential != nil:
			r.storeCred(*p.Credential)
		case err == nil:
			r.cfg.Logf("fleetd: cred.renew refused: %s", p.Reason)
			return
		default:
			r.cfg.Logf("fleetd: cred.renew: %v", err)
		}
	}
}

// RotateKey swaps the node key now (also run when the key is older than KeyRotateDays): node.key.new and
// a rename, key.rotate sealed by the old key; on ok the link seals with the new key, else the swap rolls back.
func (r *Runtime) RotateKey(ctx context.Context) error {
	r.mnx.rotMu.Lock()
	defer r.mnx.rotMu.Unlock()
	l, id := r.Link(), r.selfIDStr()
	if l == nil || !r.up.Load() || ctx.Err() != nil {
		return errs.New(errs.EUnavailable, "fleetd: key rotation needs the link up")
	}
	_, nk, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return err
	}
	rr, err := cred.NewRotation(id, r.nodeKey().Public().(ed25519.PublicKey), nk, time.Now())
	if err != nil {
		return err
	}
	if err := cred.WriteKeyAtomic(r.cfg.StateDir, nk); err != nil {
		return err
	}
	rep, err := l.Request("key.rotate", id, rr, 10*time.Second)
	var p struct {
		OK     bool   `json:"ok"`
		Reason string `json:"reason"`
	}
	if err == nil {
		err = json.Unmarshal(rep.Payload, &p)
	}
	if err == nil && !p.OK {
		err = errs.New(errs.EForbidden, "fleetd: key.rotate refused: "+p.Reason)
	}
	if err != nil {
		return errors.Join(err, cred.RollbackKey(r.cfg.StateDir))
	}
	r.mnx.key.Store(&nk)
	return cred.CommitKey(r.cfg.StateDir)
}
