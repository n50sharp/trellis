// The overlord's Nous token refresher (v1.1.0 card N1d, R190; docs/nous-subscription-assessment.md sections 1, 2
// point 3 and 3 card 3; design docs/78-v110-design.md section 6: background work, never inside a reply).
//
// Ported from Hermes Agent (MIT License, Copyright (c) Nous Research; https://github.com/NousResearch/hermes-agent):
//   - hermes_cli/nous_auth_keepalive.py: the keepalive timing. The tick is a quarter of the token lifetime the
//     portal issued (_tick_seconds: TICKS_PER_LIFETIME = 4), capped at 15 min and floored at 60 s; a token is
//     refreshed when it would not outlive the next tick plus the 120 s skew (_refresh_horizon_seconds,
//     auth_constants.py ACCESS_TOKEN_REFRESH_SKEW_SECONDS).
//   - hermes_cli/auth_nous.py _refresh_access_token: POST {portal}/api/oauth/token with the refresh token in the
//     x-nous-refresh-token header and grant_type=refresh_token; 5xx and the Vercel checkpoint (403/429 +
//     x-vercel-mitigated, Retry-After) keep the tokens and retry; invalid_grant / invalid_token /
//     refresh_token_reused (hermes_cli/auth.py _OAUTH_GRANT_DEAD_CODES), any "reuse" description, and a 401/403
//     without a code end the session (relogin) and are never retried with the old token.
//   - Hermes's shared-copy write-back (persist the rotated pair before anything uses it): here the vault.
//
// Kheira differences: one refresher per overlord core, started only when signed in; a mutex plus a claim file in
// the state dir means one refresh at a time even across two core processes (Hermes uses a process lock on
// auth.json). Order per refresh: the new refresh, expiry and access tokens go to the vault first, then the egress
// secret (provider.nous, or the legacy nous) is rotated to the new JWT, so egress injects it unchanged. The owner's
// API key is copied once to nous_api_key and never overwritten (the fallback, N1f).
package nousauth

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/vault"
)

const (
	// SecretAPIKey keeps the owner's Nous API key once the egress secret carries the subscription JWT.
	SecretAPIKey = "nous_api_key"
	// EgressSecret is the node secret the Nous egress profile injects (Welcome page name); LegacyEgressSecret is
	// the name the install lines used before it.
	EgressSecret       = "provider.nous"
	LegacyEgressSecret = "nous"
	// RefreshGrantType is the OAuth grant of a token refresh.
	RefreshGrantType = "refresh_token"

	// Hermes keepalive timing (nous_auth_keepalive.py, auth_constants.py).
	DefaultSkew      = 120 * time.Second
	DefaultMinTick   = 60 * time.Second
	DefaultMaxTick   = 15 * time.Minute
	ticksPerLifetime = 4

	// claimTTL: a claim file older than this belongs to a core that died mid-refresh (one refresh takes at most the
	// 30 s HTTP timeout plus a vault write).
	claimTTL  = 2 * time.Minute
	claimPoll = 25 * time.Millisecond
	refreshBy = "core:nous-refresh" // vault "by" of every change the refresher makes
)

// ErrSessionEnded: the portal refused the refresh token for good (invalid_grant or reuse). The owner signs in again.
var ErrSessionEnded = errs.New(errs.EExpired, "The Nous sign-in ended; sign in again on the overlord")

// Refresher keeps the overlord's Nous tokens fresh in the background. Zero fields get defaults.
type Refresher struct {
	Vault     *vault.Vault
	ClientID  func() string // read at each refresh (core.toml can change); nil -> DefaultClientID
	PortalURL string
	HTTP      *http.Client
	Now       func() time.Time                                 // token clock (expiry, ticks); nil -> time.Now
	Sleep     func(ctx context.Context, d time.Duration) error // tick and back-off waits; nil -> a real timer
	ClaimPath string                                           // claim file shared by every core on this state dir; "" -> mutex only
	Skew      time.Duration
	MinTick   time.Duration
	MaxTick   time.Duration
	Logf      func(format string, args ...any)
	OnUse     func(access string) // test hook: called once the new access token is handed on (egress secret)

	onClaimWait func() // test hook: called each time Refresh waits for a claim another core holds

	mu sync.Mutex // one refresh at a time in this process; also held by sign-in and sign-out (Manager)

	smu      sync.Mutex
	ctx      context.Context
	running  bool
	state    string // "" or StateExpired
	message  string
	lifetime time.Duration
}

func (r *Refresher) client() *Client {
	id := DefaultClientID
	if r.ClientID != nil {
		id = r.ClientID()
	}
	return &Client{PortalURL: r.PortalURL, ClientID: id, HTTP: r.HTTP, Now: r.Now, Sleep: r.Sleep}
}

func (r *Refresher) logf(format string, args ...any) {
	if r.Logf != nil {
		r.Logf(format, args...)
	}
}

func durOr(d, def time.Duration) time.Duration {
	if d > 0 {
		return d
	}
	return def
}

// State is "" while the refresher is healthy, or StateExpired with a plain message after the portal ended the session.
func (r *Refresher) State() (string, string) {
	r.smu.Lock()
	defer r.smu.Unlock()
	return r.state, r.message
}

// Running reports whether the background loop is running.
func (r *Refresher) Running() bool {
	r.smu.Lock()
	defer r.smu.Unlock()
	return r.running
}

// Start remembers ctx and starts the background loop when the overlord is signed in. Without tokens it does
// nothing; SignedIn starts it later.
func (r *Refresher) Start(ctx context.Context) {
	r.smu.Lock()
	r.ctx = ctx
	r.smu.Unlock()
	r.kick()
}

// SignedIn is called after a new sign-in saved its tokens: it clears an ended session and starts the loop.
func (r *Refresher) SignedIn() {
	r.smu.Lock()
	r.state, r.message, r.lifetime = "", "", 0
	r.smu.Unlock()
	r.kick()
}

func (r *Refresher) kick() {
	r.smu.Lock()
	defer r.smu.Unlock()
	if r.ctx == nil || r.running || r.state == StateExpired || r.ctx.Err() != nil || !SignedIn(r.Vault) {
		return
	}
	r.running = true
	go r.loop(r.ctx)
}

func (r *Refresher) loop(ctx context.Context) {
	defer func() {
		r.smu.Lock()
		r.running = false
		r.smu.Unlock()
	}()
	r.syncEgress()
	var backoff time.Duration
	for ctx.Err() == nil {
		if st, _ := r.State(); st == StateExpired || !SignedIn(r.Vault) {
			return
		}
		if due, wait, known := r.plan(); !due {
			if err := r.client().sleep(ctx, wait); err != nil {
				return
			}
			if known {
				continue
			}
			// No expiry stored: refresh once per tick (Hermes treats an unknown expiry as expiring).
		}
		err := r.Refresh(ctx)
		var re *refreshErr
		switch {
		case err == nil:
			backoff = 0
		case errors.Is(err, ErrSessionEnded):
			return
		case errors.As(err, &re):
			backoff = nextBackoff(backoff, 5*time.Second, re.reply)
			r.logf("nousauth: token refresh failed, retrying in %s: %s", backoff, re.msg)
			if r.client().sleep(ctx, backoff) != nil {
				return
			}
		default:
			if ctx.Err() != nil {
				return
			}
			backoff = nextBackoff(backoff, 5*time.Second, nil)
			r.logf("nousauth: token refresh failed, retrying in %s: %v", backoff, err)
			if r.client().sleep(ctx, backoff) != nil {
				return
			}
		}
	}
}

// expiresAt reads nous_expires_at; ok is false when no expiry is stored.
func (r *Refresher) expiresAt() (time.Time, bool) {
	if !live(r.Vault, SecretExpiresAt) {
		return time.Time{}, false
	}
	b, err := r.Vault.Use(vault.ScopeNode, SecretExpiresAt, "core", "nous.refresh", "")
	if err != nil {
		return time.Time{}, false
	}
	t, err := time.Parse(time.RFC3339, string(b))
	return t, err == nil
}

// plan says whether a refresh is due now, else how long to wait; known is false when no expiry is stored. Hermes
// keepalive: tick = lifetime/4 within [MinTick, MaxTick]; due once the token would not outlive the next tick plus
// the skew.
func (r *Refresher) plan() (due bool, wait time.Duration, known bool) {
	exp, ok := r.expiresAt()
	r.smu.Lock()
	life := r.lifetime
	r.smu.Unlock()
	left := exp.Sub(r.client().now())
	if life <= 0 && ok {
		life = left
	}
	tick := durOr(r.MaxTick, DefaultMaxTick)
	if life > 0 {
		tick = max(durOr(r.MinTick, DefaultMinTick), min(tick, life/ticksPerLifetime))
	}
	if !ok {
		return false, tick, false
	}
	horizon := tick + durOr(r.Skew, DefaultSkew)
	if left <= horizon {
		return true, 0, true
	}
	return false, min(tick, left-horizon), true
}

// due: no expiry stored counts as due (the loop only gets here once per tick then).
func (r *Refresher) due() bool {
	due, _, known := r.plan()
	return due || !known
}

// refreshErr is a refresh that may be retried; the tokens are kept.
type refreshErr struct {
	msg   string
	reply *reply
}

func (e *refreshErr) Error() string { return "nous refresh: " + e.msg }

// Refresh redeems the refresh token when a refresh is due: one at a time (mutex + claim file), re-checking the
// vault after the claim so a refresh another core just made is not repeated. Write-back before use.
func (r *Refresher) Refresh(ctx context.Context) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if st, _ := r.State(); st == StateExpired {
		return ErrSessionEnded
	}
	release, err := r.claim(ctx)
	if err != nil {
		return err
	}
	defer release()
	if !SignedIn(r.Vault) {
		return nil // signed out meanwhile
	}
	if !live(r.Vault, SecretRefresh) {
		return r.end("no refresh token is stored")
	}
	if !r.due() {
		return nil // another core refreshed while this one waited for the claim
	}
	rt, err := r.Vault.Use(vault.ScopeNode, SecretRefresh, "core", "nous.refresh", "")
	if err != nil {
		return err
	}
	defer clear(rt)
	c := r.client()
	resp, err := c.post(ctx, "/api/oauth/token", url.Values{"grant_type": {RefreshGrantType}, "client_id": {c.ClientID}},
		http.Header{"X-Nous-Refresh-Token": {string(rt)}})
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return &refreshErr{msg: "the Nous portal could not be reached: " + err.Error()}
	}
	switch {
	case resp.status == http.StatusOK:
		tok, err := c.parseToken(resp)
		if err != nil {
			// The refresh token was redeemed but no usable token came back: it cannot be used again.
			return r.end("the portal sent no access token")
		}
		return r.saveAndUse(ctx, c, tok)
	case resp.status >= 500 || resp.edgeBlocked() || resp.status == http.StatusTooManyRequests:
		return &refreshErr{msg: "the Nous portal is busy or asked for a browser check (HTTP " + strconv.Itoa(resp.status) + ")", reply: resp}
	}
	code := resp.oauth.Error
	if code == "" && (resp.status == http.StatusUnauthorized || resp.status == http.StatusForbidden) {
		code = "invalid_grant"
	}
	if strings.Contains(strings.ToLower(resp.oauth.Description), "reuse") || code == "refresh_token_reused" {
		return r.end("Nous saw the sign-in used twice and ended it for safety")
	}
	switch code {
	case "invalid_grant", "invalid_token":
		return r.end("the Nous portal refused the saved sign-in (" + code + ")")
	}
	return &refreshErr{msg: fmt.Sprintf("the Nous portal answered HTTP %d %s", resp.status, code), reply: resp}
}

// saveAndUse writes the new pair to the vault (retrying: the old refresh token is already spent), then hands the
// new access token on by rotating the egress secret.
func (r *Refresher) saveAndUse(ctx context.Context, c *Client, tok Token) error {
	var err error
	for i := range 5 {
		if err = SaveTokens(r.Vault, refreshBy, tok); err == nil {
			break
		}
		if c.sleep(ctx, time.Duration(1<<i)*time.Second) != nil {
			break
		}
	}
	if err != nil {
		return r.end("the new Nous token could not be saved (" + err.Error() + ")")
	}
	r.smu.Lock()
	r.lifetime = time.Duration(tok.ExpiresIn) * time.Second
	r.smu.Unlock()
	if err := r.publish(tok.AccessToken); err != nil {
		r.logf("nousauth: egress secret not updated (next refresh retries): %v", err)
		return nil
	}
	if r.OnUse != nil {
		r.OnUse(tok.AccessToken)
	}
	return nil
}

// end marks the session ended: the dead refresh token is revoked (never retried) and the owner page says why.
func (r *Refresher) end(why string) error {
	if live(r.Vault, SecretRefresh) {
		if err := r.Vault.Revoke(vault.ScopeNode, SecretRefresh, refreshBy); err != nil {
			r.logf("nousauth: revoke the dead refresh token: %v", err)
		}
	}
	r.smu.Lock()
	r.state, r.message = StateExpired, "The Nous sign-in ended: "+why+"; sign in again on the overlord"
	r.smu.Unlock()
	r.logf("nousauth: %s", why)
	return ErrSessionEnded
}

// egressName is the secret the Nous egress profile injects: provider.nous, else the legacy nous, else provider.nous
// (created on first use).
func egressName(v *vault.Vault) string {
	if !live(v, EgressSecret) && live(v, LegacyEgressSecret) {
		return LegacyEgressSecret
	}
	return EgressSecret
}

// looksLikeJWT: a subscription token (three base64url parts, header starting eyJ), never an API key.
func looksLikeJWT(s string) bool { return strings.HasPrefix(s, "eyJ") && strings.Count(s, ".") == 2 }

// publish keeps the owner's API key (copied once to nous_api_key, never overwritten) and rotates the egress secret
// to access. Called only after the vault holds the new tokens.
func (r *Refresher) publish(access string) error {
	return publishEgress(r.Vault, egressName(r.Vault), access, refreshBy)
}

// publishEgress rotates egress secret name to access, keeping the owner's API key (copied once to nous_api_key, never
// overwritten). Shared by the overlord's refresher and a minion adopting a pushed token (N1e).
func publishEgress(v *vault.Vault, name, access, by string) error {
	if !live(v, name) {
		return v.Put(vault.ScopeNode, name, []byte(access), by)
	}
	cur, err := v.Use(vault.ScopeNode, name, "core", "nous.refresh", "")
	if err != nil {
		return err
	}
	defer clear(cur)
	if string(cur) == access {
		return nil
	}
	if !live(v, SecretAPIKey) && !looksLikeJWT(string(cur)) {
		if err := v.Put(vault.ScopeNode, SecretAPIKey, cur, by); err != nil {
			return err
		}
	}
	return v.Rotate(vault.ScopeNode, name, []byte(access), by)
}

// syncEgress hands the current access token on when the loop starts (first sign-in, or a core restart).
func (r *Refresher) syncEgress() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !SignedIn(r.Vault) {
		return
	}
	acc, err := r.Vault.Use(vault.ScopeNode, SecretAccess, "core", "nous.refresh", "")
	if err == nil {
		err = r.publish(string(acc))
		clear(acc)
	}
	if err != nil {
		r.logf("nousauth: egress secret not updated: %v", err)
	}
}

// claim takes the claim file (O_EXCL), waiting while another core holds it; a claim older than claimTTL is from a
// core that died and is broken. The returned release removes it.
func (r *Refresher) claim(ctx context.Context) (func(), error) {
	if r.ClaimPath == "" {
		return func() {}, nil
	}
	for {
		f, err := os.OpenFile(r.ClaimPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if err == nil {
			_, _ = fmt.Fprintf(f, "pid %d at %s\n", os.Getpid(), time.Now().UTC().Format(time.RFC3339))
			_ = f.Close()
			return func() { _ = os.Remove(r.ClaimPath) }, nil
		}
		if !os.IsExist(err) {
			return nil, err
		}
		if fi, err := os.Stat(r.ClaimPath); err == nil && time.Since(fi.ModTime()) > claimTTL {
			r.logf("nousauth: breaking a stale refresh claim from %s", fi.ModTime().UTC().Format(time.RFC3339))
			_ = os.Remove(r.ClaimPath)
			continue
		}
		if r.onClaimWait != nil {
			r.onClaimWait()
		}
		// The claim wait is real time (the claim file is shared with other processes), not the token clock.
		t := time.NewTimer(claimPoll)
		select {
		case <-ctx.Done():
			t.Stop()
			return nil, ctx.Err()
		case <-t.C:
		}
	}
}
