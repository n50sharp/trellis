// Minions get the current Nous token from the overlord (v1.1.0 card N1e, R190; docs/nous-subscription-assessment.md
// section 2 point 4 and section 3 card 4; design docs/78-v110-design.md section 6: no work inside a reply).
//
// Only ONE machine holds and refreshes the sign-in (refresh tokens are single use): the overlord. Each minion
// receives the access token and its expiry, never the refresh token (Pushed has no field for it), writes them to its
// own vault and rotates its own egress secret, and never calls the portal (no function here takes an HTTP client).
//
// Design taken from Hermes Agent (MIT License, Copyright (c) Nous Research), agent/credential_pool_bound_refresh.py:
// a rotation written by the one process that owns the refresh is adopted only when it is newer, and a dead token is
// never handed back for a request. Hermes shares one auth file per machine, so its transport does not fit; Kheira
// carries Pushed over the overlord-minion credential channel (fleetd cred_server.go / cred_client.go).
package nousauth

import (
	"context"
	"sync"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/vault"
)

// StateWaiting: the minion's token is past expiry and the overlord has not sent a newer one; model calls stop.
const (
	StateWaiting   = "waiting_for_overlord"
	WaitingMessage = "waiting for the overlord"
)

// Pushed is the only Nous value that leaves the overlord: the access token and its expiry. There is deliberately no
// refresh token field.
type Pushed struct {
	AccessToken string    `json:"access_token"`
	ExpiresAt   time.Time `json:"expires_at"`
}

var (
	// tokMu: the three Nous secrets change together (SaveTokens, ClearTokens, SaveFromOverlord); Current reads under
	// it, so a push never pairs a new expiry with the old access token.
	tokMu    sync.RWMutex
	watchMu  sync.Mutex
	watchers = map[*vault.Vault]chan struct{}{}
)

// Changed returns a channel that closes at the next change of v's Nous tokens (SaveTokens, ClearTokens,
// SaveFromOverlord). Take it before reading the vault so no change is missed.
func Changed(v *vault.Vault) <-chan struct{} {
	watchMu.Lock()
	defer watchMu.Unlock()
	ch, ok := watchers[v]
	if !ok {
		ch = make(chan struct{})
		watchers[v] = ch
	}
	return ch
}

func notify(v *vault.Vault) {
	watchMu.Lock()
	defer watchMu.Unlock()
	if ch, ok := watchers[v]; ok {
		close(ch)
		delete(watchers, v) // only vaults someone waits on stay in the map
	}
}

func recorded(v *vault.Vault, name string) bool {
	for _, m := range v.List(vault.ScopeNode) {
		if m.Name == name {
			return true
		}
	}
	return false
}

func readSecret(v *vault.Vault, name, purpose string) (string, bool) {
	if !live(v, name) {
		return "", false
	}
	b, err := v.Use(vault.ScopeNode, name, "core", purpose, "")
	if err != nil {
		return "", false
	}
	defer clear(b)
	return string(b), true
}

func storedExpiry(v *vault.Vault, purpose string) (time.Time, bool) {
	s, ok := readSecret(v, SecretExpiresAt, purpose)
	if !ok {
		return time.Time{}, false
	}
	t, err := time.Parse(time.RFC3339, s)
	return t, err == nil
}

// Expiry is the stored expiry of v's Nous token (ok false when none is recorded); the minion's watcher sleeps until it.
func Expiry(v *vault.Vault) (time.Time, bool) {
	if v == nil {
		return time.Time{}, false
	}
	return storedExpiry(v, "nous.expiry")
}

// Current is what the overlord sends: its live access token and expiry (zero when none is stored). ok is false when
// it holds no access token.
func Current(v *vault.Vault) (Pushed, bool) {
	if v == nil {
		return Pushed{}, false
	}
	tokMu.RLock()
	defer tokMu.RUnlock()
	acc, ok := readSecret(v, SecretAccess, "nous.push")
	if !ok {
		return Pushed{}, false
	}
	exp, _ := storedExpiry(v, "nous.push")
	return Pushed{AccessToken: acc, ExpiresAt: exp}, true
}

// WaitNewer is the overlord's push: it returns the current token at once when its expiry differs from have (a minion
// that joins or comes back sends the zero time), else waits up to hold for the next change (a refresh or sign-in).
// ok is false when nothing newer came within hold or ctx ended. Run it outside any reply path: it blocks.
func WaitNewer(ctx context.Context, v *vault.Vault, have time.Time, hold time.Duration) (Pushed, bool) {
	t := time.NewTimer(hold)
	defer t.Stop()
	for {
		ch := Changed(v)
		if p, ok := Current(v); ok && !p.ExpiresAt.Equal(have) {
			return p, true
		}
		select {
		case <-ctx.Done():
			return Pushed{}, false
		case <-t.C:
			return Pushed{}, false
		case <-ch:
		}
	}
}

// overlordVault: a vault holding the refresh token belongs to the machine that holds the sign-in (the overlord, or a
// local minion sharing its vault); its own refresher keeps it, so the minion side never writes or revokes there.
func overlordVault(v *vault.Vault) bool { return live(v, SecretRefresh) }

// SaveFromOverlord stores a token the overlord pushed in the minion's own vault (nous_expires_at, then nous_access)
// and rotates the minion's egress secret to it (the owner's API key is copied once to nous_api_key, as on the
// overlord). It adopts only a newer, unexpired token; adopted is false otherwise.
func SaveFromOverlord(v *vault.Vault, by string, p Pushed, now time.Time) (adopted bool, err error) {
	if v == nil || p.AccessToken == "" {
		return false, errs.New(errs.EBadRequest, "nous: vault and access token are required")
	}
	tokMu.Lock()
	defer tokMu.Unlock()
	if overlordVault(v) {
		return false, nil
	}
	if !p.ExpiresAt.IsZero() && !now.Before(p.ExpiresAt) {
		return false, nil // already dead: never handed to a model call
	}
	cur, have := readSecret(v, SecretAccess, "nous.push")
	if have && cur == p.AccessToken {
		return false, nil
	}
	if exp, ok := storedExpiry(v, "nous.push"); ok && !p.ExpiresAt.IsZero() && !p.ExpiresAt.After(exp) {
		return false, nil // an older push arriving late never rolls the minion back
	}
	if p.ExpiresAt.IsZero() {
		if live(v, SecretExpiresAt) {
			err = v.Revoke(vault.ScopeNode, SecretExpiresAt, by)
		}
	} else {
		err = store(v, SecretExpiresAt, []byte(p.ExpiresAt.UTC().Format(time.RFC3339)), by)
	}
	if err == nil {
		err = store(v, SecretAccess, []byte(p.AccessToken), by)
	}
	if err == nil {
		err = publishEgress(v, minionEgressName(v), p.AccessToken, by)
	}
	if err != nil {
		return false, err
	}
	defer notify(v) // wakes waiters; they read once tokMu is released
	return true, nil
}

// minionEgressName keeps the name the minion's egress profile uses, also after StopIfExpired revoked it: the live
// one, else the one on record, else provider.nous.
func minionEgressName(v *vault.Vault) string {
	switch {
	case live(v, EgressSecret):
		return EgressSecret
	case live(v, LegacyEgressSecret):
		return LegacyEgressSecret
	case recorded(v, EgressSecret):
		return EgressSecret
	case recorded(v, LegacyEgressSecret):
		return LegacyEgressSecret
	}
	return EgressSecret
}

// StopIfExpired stops model calls on a minion whose pushed token is past expiry: nous_access and an egress secret
// holding that token are revoked, so egress has nothing to send (no 401 loop) and MinionState says "waiting for the
// overlord". nous_expires_at stays as the record. The minion never refreshes; the next push brings it back.
func StopIfExpired(v *vault.Vault, by string, now time.Time) (stopped bool, err error) {
	if v == nil {
		return false, nil
	}
	tokMu.Lock()
	defer tokMu.Unlock()
	if overlordVault(v) {
		return false, nil
	}
	exp, ok := storedExpiry(v, "nous.push")
	if !ok || now.Before(exp) {
		return false, nil
	}
	acc, have := readSecret(v, SecretAccess, "nous.push")
	if !have {
		return false, nil // already stopped
	}
	name := minionEgressName(v)
	if cur, ok := readSecret(v, name, "nous.push"); ok && cur == acc {
		if err := v.Revoke(vault.ScopeNode, name, by); err != nil {
			return false, err
		}
	}
	if err := v.Revoke(vault.ScopeNode, SecretAccess, by); err != nil {
		return false, err
	}
	return true, nil
}

// MinionState is the minion's Nous state for its status: signed_in, waiting_for_overlord (with WaitingMessage), or
// signed_out. It never carries a token value.
func MinionState(v *vault.Vault, now time.Time) (string, string) {
	if v == nil {
		return StateSignedOut, ""
	}
	if exp, ok := storedExpiry(v, "nous.state"); ok && !now.Before(exp) {
		return StateWaiting, WaitingMessage
	}
	if SignedIn(v) {
		return StateSignedIn, ""
	}
	if recorded(v, SecretExpiresAt) {
		return StateWaiting, WaitingMessage
	}
	return StateSignedOut, ""
}
