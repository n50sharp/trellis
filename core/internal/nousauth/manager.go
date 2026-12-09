// Nous tokens in the vault and the one running sign-in on the overlord (v1.1.0 card N1b, R190).
// Shapes follow Hermes hermes_cli/auth_nous.py (access_token, refresh_token, expires_at); unlike Hermes, which
// keeps them in ~/.hermes/auth.json, Kheira keeps them only in the encrypted vault (node scope).
package nousauth

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/vault"
)

// Vault secret names (node scope). No egress profile names them, so no agent ever gets them (N1f wires use).
const (
	SecretAccess    = "nous_access"
	SecretRefresh   = "nous_refresh"
	SecretExpiresAt = "nous_expires_at"
)

// Sign-in states reported by GET /ops/setup/nous/status.
const (
	StateNotConfigured = "not_configured"
	StatePending       = "pending"
	StateSignedIn      = "signed_in"
	StateExpired       = "expired"
	StateSignedOut     = "signed_out"
)

func live(v *vault.Vault, name string) bool {
	for _, m := range v.List(vault.ScopeNode) {
		if m.Name == name && m.Revoked == nil {
			return true
		}
	}
	return false
}

func store(v *vault.Vault, name string, value []byte, by string) error {
	if live(v, name) {
		return v.Rotate(vault.ScopeNode, name, value, by)
	}
	return v.Put(vault.ScopeNode, name, value, by)
}

// SaveTokens puts (or rotates) nous_refresh, nous_expires_at and nous_access in the vault, in that order. A missing refresh token
// or expiry revokes the old one so the three never disagree.
func SaveTokens(v *vault.Vault, by string, t Token) error {
	if v == nil || t.AccessToken == "" {
		return errs.New(errs.EBadRequest, "nous: vault and access token are required")
	}
	tokMu.Lock()
	defer tokMu.Unlock()
	defer notify(v) // minions waiting in WaitNewer get the new token (N1e)
	// The refresh token first (single use: once redeemed, the new one is the only way back), then the expiry, then
	// the access token; nothing uses the access token before all three are stored (N1d).
	for _, kv := range [][2]string{{SecretRefresh, t.RefreshToken}, {SecretExpiresAt, expiry(t)}} {
		var err error
		switch {
		case kv[1] != "":
			err = store(v, kv[0], []byte(kv[1]), by)
		case live(v, kv[0]):
			err = v.Revoke(vault.ScopeNode, kv[0], by)
		}
		if err != nil {
			return err
		}
	}
	return store(v, SecretAccess, []byte(t.AccessToken), by)
}

func expiry(t Token) string {
	if t.ExpiresAt.IsZero() {
		return ""
	}
	return t.ExpiresAt.UTC().Format(time.RFC3339)
}

// SignedIn reports whether the vault holds a live Nous access token.
func SignedIn(v *vault.Vault) bool { return v != nil && live(v, SecretAccess) }

// ClearTokens revokes every Nous secret (sign out). Revoking drops the ciphertext; the record stays (vault rule).
func ClearTokens(v *vault.Vault, by string) error {
	if v == nil {
		return errs.New(errs.EUnavailable, "nous: the vault is not running")
	}
	tokMu.Lock()
	defer tokMu.Unlock()
	defer notify(v)
	for _, name := range []string{SecretAccess, SecretRefresh, SecretExpiresAt} {
		if live(v, name) {
			if err := v.Revoke(vault.ScopeNode, name, by); err != nil {
				return err
			}
		}
	}
	return nil
}

// Pending is what the owner needs to approve the sign-in: no token, no device code.
type Pending struct {
	UserCode        string    `json:"user_code"`
	VerificationURL string    `json:"verification_url"`
	ExpiresAt       time.Time `json:"expires_at"`
}

// Status is the sign-in state for the owner page. It never carries a token value.
type Status struct {
	State           string `json:"state"`
	Message         string `json:"message,omitempty"`
	UserCode        string `json:"user_code,omitempty"`
	VerificationURL string `json:"verification_url,omitempty"`
	ExpiresAt       string `json:"expires_at,omitempty"`
}

type flow struct {
	clientID string
	pending  Pending
	state    string
	message  string
	cancel   context.CancelFunc
}

// Manager runs at most one sign-in at a time; the poll runs in the background, never inside a request.
// Zero fields get the Client defaults.
type Manager struct {
	PortalURL string
	HTTP      *http.Client
	Now       func() time.Time
	Sleep     func(ctx context.Context, d time.Duration) error

	refresh atomic.Pointer[Refresher] // SetRefresher

	startMu sync.Mutex // one device-code request at a time
	mu      sync.Mutex
	cur     *flow
}

// SetRefresher attaches the overlord's token refresher: a sign-in starts it, and a session it saw end shows as
// expired on the owner page. Safe while requests are served.
func (m *Manager) SetRefresher(r *Refresher) { m.refresh.Store(r) }

// Refresher is the attached token refresher, or nil.
func (m *Manager) Refresher() *Refresher { return m.refresh.Load() }

func (m *Manager) client(id string) *Client {
	return &Client{PortalURL: m.PortalURL, ClientID: id, HTTP: m.HTTP, Now: m.Now, Sleep: m.Sleep}
}

func (m *Manager) now() time.Time { return m.client("").now() }

// Start asks the portal for a code and polls for the token in the background. While a sign-in is pending it
// returns the same code. The placeholder client id is refused before any network call.
func (m *Manager) Start(ctx context.Context, clientID string, v *vault.Vault, by string) (Pending, error) {
	if !Configured(clientID) {
		return Pending{}, ErrNotConfigured
	}
	if v == nil {
		return Pending{}, errs.New(errs.EUnavailable, "nous: the vault is not running")
	}
	m.startMu.Lock()
	defer m.startMu.Unlock()
	m.mu.Lock()
	if f := m.cur; f != nil && f.state == StatePending && f.clientID == clientID && m.now().Before(f.pending.ExpiresAt) {
		m.mu.Unlock()
		return f.pending, nil
	}
	m.mu.Unlock()
	c := m.client(clientID)
	dc, err := c.RequestDeviceCode(ctx)
	if err != nil {
		return Pending{}, err
	}
	pctx, cancel := context.WithCancel(context.Background())
	f := &flow{clientID: clientID, state: StatePending, cancel: cancel, pending: Pending{UserCode: dc.UserCode,
		VerificationURL: dc.VerificationURL(), ExpiresAt: c.now().Add(time.Duration(dc.ExpiresIn) * time.Second).UTC()}}
	m.mu.Lock()
	if m.cur != nil && m.cur.cancel != nil {
		m.cur.cancel()
	}
	m.cur = f
	m.mu.Unlock()
	go m.run(pctx, c, f, dc, v, by)
	return f.pending, nil
}

func (m *Manager) run(ctx context.Context, c *Client, f *flow, dc DeviceCode, v *vault.Vault, by string) {
	defer f.cancel()
	tok, err := c.PollToken(ctx, dc)
	if err == nil {
		// Never drop a token the owner just approved: retry the vault write with back-off.
		for i := range 5 {
			if err = m.save(v, by, tok); err == nil || ctx.Err() != nil {
				break
			}
			_ = c.sleep(ctx, time.Duration(1<<i)*time.Second)
		}
		tok = Token{}
		if rf := m.Refresher(); err == nil && rf != nil {
			rf.SignedIn()
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.cur != f || errors.Is(err, context.Canceled) {
		return // replaced or signed out
	}
	if err == nil {
		f.state, f.message = StateSignedIn, ""
		return
	}
	// Expired, refused, or the portal failed: the code is no longer usable; say why in plain words.
	var e *errs.Error
	msg := err.Error()
	if errors.As(err, &e) {
		msg = e.Message
	}
	f.state, f.message = StateExpired, msg
}

// save writes a new sign-in's tokens while no refresh is in flight (a refresh with the old token must not
// overwrite them).
func (m *Manager) save(v *vault.Vault, by string, tok Token) error {
	if rf := m.Refresher(); rf != nil {
		rf.mu.Lock()
		defer rf.mu.Unlock()
	}
	return SaveTokens(v, by, tok)
}

// Status reports the sign-in state for clientID and the vault, without any token value.
func (m *Manager) Status(clientID string, v *vault.Vault) Status {
	if !Configured(clientID) {
		return Status{State: StateNotConfigured, Message: NotConfiguredMessage}
	}
	m.mu.Lock()
	f := m.cur
	var cur flow
	if f != nil {
		cur = *f
	}
	m.mu.Unlock()
	if f != nil && cur.state == StatePending && cur.clientID == clientID {
		return Status{State: StatePending, UserCode: cur.pending.UserCode, VerificationURL: cur.pending.VerificationURL,
			ExpiresAt: cur.pending.ExpiresAt.Format(time.RFC3339)}
	}
	if rf := m.Refresher(); rf != nil {
		if st, msg := rf.State(); st == StateExpired {
			return Status{State: StateExpired, Message: msg}
		}
	}
	if SignedIn(v) {
		return Status{State: StateSignedIn}
	}
	if f != nil && cur.state == StateExpired {
		return Status{State: StateExpired, Message: cur.message}
	}
	return Status{State: StateSignedOut}
}

// SignOut stops a pending sign-in and revokes the stored Nous tokens.
func (m *Manager) SignOut(v *vault.Vault, by string) error {
	m.mu.Lock()
	if m.cur != nil {
		m.cur.cancel()
		m.cur = nil
	}
	m.mu.Unlock()
	if rf := m.Refresher(); rf != nil { // never clear the tokens under a refresh in flight
		rf.mu.Lock()
		defer rf.mu.Unlock()
	}
	return ClearTokens(v, by)
}
