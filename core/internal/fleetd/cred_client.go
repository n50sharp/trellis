package fleetd

// Minion channel credential and node key rotation (card T082): specs/007-m2-join-and-trust/spec.md design
// decisions 7 and 8, scenarios 5 and 6. The credential is the NATS token when RequireCred is on and is
// renewed at half life with cred.renew; key.rotate is sealed by the old key and proven by the new one.

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"sync"
	"time"

	"trellis.dev/core/internal/cred"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/heartbeat"
	"trellis.dev/core/internal/nousauth"
)

func (r *Runtime) storeCred(c cred.Credential) {
	if err := cred.SaveCred(r.cfg.StateDir, c); err != nil {
		r.cfg.Logf("fleetd: save cred.json: %v", err)
	}
	r.mnx.cred.Store(&c)
}

func (r *Runtime) commitIfConfirmed() {
	if _, err := os.Stat(r.fpath(cred.KeyFile + ".old")); err != nil {
		return
	}
	r.mnx.rotMu.Lock()
	defer r.mnx.rotMu.Unlock()
	_ = cred.CommitKey(r.cfg.StateDir)
}

// keepFresh runs once per session: it starts a due key rotation and, with RequireCred, the renewal loop.
// The returned channel closes when the session must drop (renewal refused, or the credential expired).
func (r *Runtime) keepFresh(ctx context.Context, id string, prevLease *heartbeat.Lease) <-chan struct{} {
	if t, err := cred.KeyCreated(r.cfg.StateDir); err == nil && cred.Due(t, r.cfg.KeyRotateDays, time.Now()) {
		r.goRun(ctx, func(ctx context.Context) {
			if err := r.RotateKey(ctx); err != nil {
				r.cfg.Logf("fleetd: key rotation: %v", err)
			}
		})
	}
	if _, err := os.Stat(r.fpath(cred.KeyFile + ".old")); err == nil && r.cfg.Heartbeat != nil {
		r.goRun(ctx, func(ctx context.Context) {
			t := time.NewTicker(50 * time.Millisecond)
			defer t.Stop()
			for {
				if r.leasep.Load() != prevLease {
					r.commitIfConfirmed()
					return
				}
				select {
				case <-ctx.Done():
					return
				case <-t.C:
				}
			}
		})
	}
	r.goRun(ctx, func(ctx context.Context) { r.nousLoop(ctx, id) })
	r.startNousExpiryWatch()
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
			r.commitIfConfirmed()
		case err == nil:
			r.cfg.Logf("fleetd: cred.renew refused: %s", p.Reason)
			return
		default:
			r.cfg.Logf("fleetd: cred.renew: %v", err)
		}
	}
}

// nousLoop is the minion side of the Nous push (v1.1.0 card N1e, R190): one Nous wait open per session. The first
// asks with nous_have "" (joining or back: the current token at once); later ones send the expiry last received, so
// the overlord answers on its next refresh. An adopted token goes to this minion's own vault and egress secret
// (nousauth.SaveFromOverlord, newer only). The minion never refreshes and never calls the portal.
func (r *Runtime) nousLoop(ctx context.Context, id string) {
	have := ""
	for wait := time.Duration(0); ; {
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		wait = r.cfg.RetryEvery // after a failure; a good answer asks again at once
		v, l := r.nousVault(), r.Link()
		if v == nil || l == nil {
			continue // the vault comes up with trellisd serve
		}
		rep, err := nousRequest(ctx, l, id, have)
		if ctx.Err() != nil {
			return
		}
		var p struct {
			OK     bool   `json:"ok"`
			Reason string `json:"reason"`
			Nous   *struct {
				AccessToken string `json:"access_token"`
				ExpiresAt   string `json:"expires_at"`
			} `json:"nous"`
		}
		if err == nil {
			err = json.Unmarshal(rep.Payload, &p)
		}
		switch {
		case err != nil:
			r.cfg.Logf("fleetd: nous wait: %v", err)
			continue
		case !p.OK:
			r.cfg.Logf("fleetd: nous wait refused: %s", p.Reason)
			continue
		case p.Nous == nil:
			if have == "" {
				have = time.Time{}.Format(time.RFC3339) // the overlord holds no token yet: wait for its sign-in
			}
		default:
			exp, _ := time.Parse(time.RFC3339, p.Nous.ExpiresAt)
			have = exp.UTC().Format(time.RFC3339) // also for a token not adopted, so the next ask waits
			if _, err := nousauth.SaveFromOverlord(v, "fleet:overlord", nousauth.Pushed{AccessToken: p.Nous.AccessToken,
				ExpiresAt: exp}, time.Now()); err != nil {
				r.cfg.Logf("fleetd: save the overlord's Nous token: %v", err)
				continue
			}
		}
		wait = 0
	}
}

// nousRequest sends one Nous wait. The request runs in its own goroutine so a session or runtime that ends does not
// sit out the overlord's hold (it ends by itself at the timeout or when the connection closes).
func nousRequest(ctx context.Context, l *fleet.Link, id, have string) (envelope.Envelope, error) {
	type res struct {
		rep envelope.Envelope
		err error
	}
	ch := make(chan res, 1)
	go func() {
		rep, err := l.Request("cred.renew", id, map[string]string{"nonce": nonce(),
			"ts": time.Now().UTC().Format(time.RFC3339), "nous_have": have}, NousHold+30*time.Second)
		ch <- res{rep, err}
	}()
	select {
	case <-ctx.Done():
		return envelope.Envelope{}, ctx.Err()
	case x := <-ch:
		return x.rep, x.err
	}
}

// startNousExpiryWatch runs once per runtime (also while the link is down): when the minion's Nous token passes its
// expiry with no newer one from the overlord, nousauth.StopIfExpired revokes it so model calls stop with
// "waiting for the overlord" instead of looping on 401s. The next push brings the minion back.
func (r *Runtime) startNousExpiryWatch() {
	if _, started := nousWatching.LoadOrStore(r, true); started {
		return
	}
	ctx := r.nousCtx()
	r.onClose(func() { nousWatching.Delete(r) })
	go func() {
		for {
			wait := r.cfg.RetryEvery // no vault yet: it comes up with trellisd serve
			var changed <-chan struct{}
			if v := r.nousVault(); v != nil {
				wait = time.Minute // a push wakes it (changed); the expiry shortens it
				changed = nousauth.Changed(v)
				if stopped, err := nousauth.StopIfExpired(v, "fleet:overlord", time.Now()); err != nil {
					r.cfg.Logf("fleetd: stop the expired Nous token: %v", err)
				} else if stopped {
					r.cfg.Logf("fleetd: Nous token expired: %s", nousauth.WaitingMessage)
				}
				if exp, ok := nousauth.Expiry(v); ok {
					if d := time.Until(exp); d > 0 && d < wait {
						wait = d
					}
				}
			}
			select {
			case <-ctx.Done():
				return
			case <-changed:
			case <-time.After(wait):
			}
		}
	}()
}

var nousWatching sync.Map // *Runtime -> true while its expiry watch runs

func (r *Runtime) sendRotate(l *fleet.Link, id string, rr cred.RotationRequest, timeout time.Duration) error {
	rep, err := l.Request("key.rotate", id, rr, timeout)
	var p struct {
		OK     bool   `json:"ok"`
		Reason string `json:"reason"`
	}
	if err == nil {
		err = json.Unmarshal(rep.Payload, &p)
	}
	if err == nil && !p.OK {
		return errs.New(errs.EForbidden, "fleetd: key.rotate refused: "+p.Reason)
	}
	return err
}

// recoverPendingKey resolves a pending key swap left by a crash before CommitKey/RollbackKey: resend
// key.rotate sealed by node.key.old; commit on ok, roll back on explicit refusal, or keep node.key
// (new) on timeout (the overlord may already have rotated and expired the old key's 10-minute grace).
func (r *Runtime) recoverPendingKey(ctx context.Context, id string) {
	b, err := os.ReadFile(r.fpath(cred.KeyFile + ".old"))
	if err != nil {
		return
	}
	seed, derr := hex.DecodeString(strings.TrimSpace(string(b)))
	if derr != nil || len(seed) != ed25519.SeedSize {
		return
	}
	oldKey, newKey := ed25519.NewKeyFromSeed(seed), r.nodeKey()
	rr, err := cred.NewRotation(id, oldKey.Public().(ed25519.PublicKey), newKey, time.Now())
	if err != nil || ctx.Err() != nil {
		return
	}
	r.mnx.rotMu.Lock()
	defer r.mnx.rotMu.Unlock()
	r.mnx.key.Store(&oldKey)
	err = r.sendRotate(r.Link(), id, rr, min(max(r.cfg.RetryEvery*5, 500*time.Millisecond), 5*time.Second))
	var e *errs.Error
	switch {
	case err == nil:
		r.mnx.key.Store(&newKey)
		_ = cred.CommitKey(r.cfg.StateDir)
	case errors.As(err, &e) && e.Code == errs.EForbidden:
		_ = cred.RollbackKey(r.cfg.StateDir)
		r.key = oldKey
	default:
		r.mnx.key.Store(&newKey)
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
	if err := r.sendRotate(l, id, rr, 10*time.Second); err != nil {
		return errors.Join(err, cred.RollbackKey(r.cfg.StateDir))
	}
	r.mnx.key.Store(&nk)
	return cred.CommitKey(r.cfg.StateDir)
}
