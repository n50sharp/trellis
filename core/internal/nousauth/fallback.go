// The Nous API key fallback, the owner's switch, and the plain Nous status lines (v1.1.0 card N1f, R190;
// docs/nous-subscription-assessment.md section 2 point 5 and section 3 card 5; design docs/78-v110-design.md
// section 6: everything here runs in the background; a status reply only reads the cached Report).
//
// Design taken from Hermes Agent (MIT License, Copyright (c) Nous Research; https://github.com/NousResearch/hermes-agent):
//   - agent/primary_auth_fallback.py primary_auth_failure_from_exc: only a dead login falls back to the backup; a plan
//     or quota limit leaves the login valid and never says "sign in again". The sign-in reason leads the line shown
//     while the backup (here the owner's API key) is in use.
//   - agent/plan_limits.py: the plan-limit line comes from cached data only (here K3's pool, through the fallback
//     events it writes to the ledger, read in the background) and a failure means no line, never an error.
//
// Kheira differences: one machine holds the sign-in (the overlord, N1d). Falling back writes the owner's API key
// (nous_api_key, kept by N1d) into the egress secret and into nous_access with no expiry, so the N1e push hands it to
// every minion unchanged; nothing new travels on the wire and the minion code is untouched. Without a key the dead
// token is revoked everywhere egress could send it, so agents stop with a plain line instead of looping on 401s.
// Config (core.toml [nous] auth) picks "subscription" or "api_key"; switching back needs a new sign-in.
package nousauth

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/vault"
)

// Modes core.toml [nous] auth picks.
const (
	ModeSubscription = "subscription"
	ModeAPIKey       = "api_key"
)

// States of a Report besides the sign-in states.
const (
	StateFallback  = "api_key_fallback" // the owner's API key is in use
	StateStopped   = "stopped"          // the sign-in is gone and no key is stored: model calls stop
	StatePlanLimit = "plan_limit"       // only the plan limit holds (no sign-in recorded on this machine)
)

// The plain lines the owner sees. No line ever carries a token value.
const (
	FallbackMessage    = "Using your Nous API key (fallback)"
	SignInAgainMessage = "Nous sign-in expired: sign in again"
	NoKeyMessage       = "No Nous API key is stored, so agents are stopped"
	// KeyChosenMessage is the refresher's line after the owner picked the API key (shown by GET /ops/setup/nous/status).
	KeyChosenMessage = FallbackMessage + "; sign in again to use the Nous subscription"

	// PlanProvider is the provider key K3's pool names Nous by (egress profile "nous").
	PlanProvider = "nous"

	fallbackBy = "core:nous-fallback" // vault "by" of every change the fallback makes
)

// ModeFromConfig reads core.toml [nous] auth: "api_key" picks the API key; anything else, or no file, the subscription.
func ModeFromConfig(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ModeSubscription
	}
	section := ""
	sc := bufio.NewScanner(bytes.NewReader(data))
	for sc.Scan() {
		line := strings.TrimSpace(stripComment(sc.Text()))
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			section = strings.TrimSpace(line[1 : len(line)-1])
			continue
		}
		k, val, ok := strings.Cut(line, "=")
		if section != "nous" || !ok || strings.TrimSpace(k) != "auth" {
			continue
		}
		val = strings.TrimSpace(val)
		if s, err := strconv.Unquote(val); err == nil {
			val = s
		} else {
			val = strings.Trim(val, "'")
		}
		switch strings.ToLower(strings.TrimSpace(val)) {
		case "api_key", "api-key", "apikey", "key":
			return ModeAPIKey
		}
		return ModeSubscription
	}
	return ModeSubscription
}

// onKey: the access token is the owner's API key (set by the fallback, or pushed by the overlord): live with no
// expiry and no refresh token. Metadata only, so a status may call it.
func onKey(v *vault.Vault) bool {
	return live(v, SecretAccess) && !live(v, SecretExpiresAt) && !live(v, SecretRefresh)
}

// stoppedNoKey: the shape stopAgents leaves on the overlord (the expiry stays as the record).
func stoppedNoKey(v *vault.Vault) bool {
	return !live(v, SecretAccess) && !live(v, SecretRefresh) && live(v, SecretExpiresAt) && !live(v, SecretAPIKey)
}

// Fallback is the overlord's background check. Zero Mode means the subscription.
type Fallback struct {
	Vault     *vault.Vault
	Refresher func() *Refresher // the overlord's refresher, or nil
	Mode      func() string     // ModeSubscription or ModeAPIKey (core.toml)
}

// Check runs one pass: when the sign-in has ended (N1d) or the owner picked the API key, it puts the owner's key in
// use (StateFallback) or, with no key stored, stops model calls (StateStopped). "" means nothing changed. Run it in the
// background only: it reads and writes the vault.
func (f *Fallback) Check() (string, error) {
	v := f.Vault
	if v == nil {
		return "", nil
	}
	mode := ModeSubscription
	if f.Mode != nil {
		mode = f.Mode()
	}
	var rf *Refresher
	if f.Refresher != nil {
		rf = f.Refresher()
	}
	ended := func() bool {
		if rf == nil {
			return false
		}
		st, _ := rf.State()
		return st == StateExpired
	}
	if mode != ModeAPIKey && !ended() {
		return "", nil
	}
	if rf != nil { // never under a refresh or a sign-in in flight (same order as Refresh: rf.mu, then tokMu)
		rf.mu.Lock()
		defer rf.mu.Unlock()
		if mode != ModeAPIKey && !ended() {
			return "", nil // a new sign-in landed meanwhile
		}
	}
	tokMu.Lock()
	st, err := fallBack(v)
	tokMu.Unlock()
	if st != "" {
		notify(v) // the N1e push wakes and hands minions the key (or nothing)
	}
	if rf != nil && mode == ModeAPIKey && (st != "" || onKey(v) || stoppedNoKey(v)) {
		rf.smu.Lock()
		if rf.state != StateExpired || st != "" {
			rf.state, rf.message = StateExpired, KeyChosenMessage
		}
		rf.smu.Unlock()
	}
	return st, err
}

// fallBack moves v onto the owner's key, or stops it without one. Caller holds tokMu.
func fallBack(v *vault.Vault) (string, error) {
	if !recorded(v, SecretAccess) && !recorded(v, SecretRefresh) {
		return "", nil // never signed in: the egress secret already is the owner's key (or nothing)
	}
	if onKey(v) {
		return "", nil
	}
	key := ownerKey(v)
	if key == "" {
		if !live(v, SecretAccess) && !live(v, SecretRefresh) {
			return "", nil // already stopped
		}
		return StateStopped, stopAgents(v)
	}
	// The sign-in ends here: its single-use refresh token is dropped (switching back needs a new sign-in) and so is
	// its expiry, so the minions' watch never stops the key.
	for _, n := range []string{SecretRefresh, SecretExpiresAt} {
		if live(v, n) {
			if err := v.Revoke(vault.ScopeNode, n, fallbackBy); err != nil {
				return "", err
			}
		}
	}
	if err := publishEgress(v, minionEgressName(v), key, fallbackBy); err != nil {
		return "", err
	}
	if err := store(v, SecretAccess, []byte(key), fallbackBy); err != nil {
		return "", err
	}
	return StateFallback, nil
}

// ownerKey is the owner's Nous API key: nous_api_key, else an egress secret that holds a key rather than the
// subscription token (the owner added one after the sign-in died; it is kept as nous_api_key from then on).
func ownerKey(v *vault.Vault) string {
	if k, ok := readSecret(v, SecretAPIKey, "nous.fallback"); ok && k != "" {
		return k
	}
	cur, ok := readSecret(v, minionEgressName(v), "nous.fallback")
	if !ok || cur == "" || looksLikeJWT(cur) {
		return ""
	}
	if acc, ok := readSecret(v, SecretAccess, "nous.fallback"); ok && acc == cur {
		return "" // the subscription token itself
	}
	if store(v, SecretAPIKey, []byte(cur), fallbackBy) != nil {
		return ""
	}
	return cur
}

// stopAgents revokes the dead token wherever egress could send it (the egress secret when it holds it, and
// nous_access, so nothing is pushed) and the refresh token. nous_expires_at stays as the record.
func stopAgents(v *vault.Vault) error {
	acc, _ := readSecret(v, SecretAccess, "nous.fallback")
	name := minionEgressName(v)
	if cur, ok := readSecret(v, name, "nous.fallback"); ok && (cur == acc || looksLikeJWT(cur)) {
		if err := v.Revoke(vault.ScopeNode, name, fallbackBy); err != nil {
			return err
		}
	}
	for _, n := range []string{SecretAccess, SecretRefresh} {
		if live(v, n) {
			if err := v.Revoke(vault.ScopeNode, n, fallbackBy); err != nil {
				return err
			}
		}
	}
	return nil
}

// Report is this machine's Nous state for fleet.status and the owner pages. It never carries a token value.
type Report struct {
	Mode      string `json:"mode,omitempty"` // overlord: core.toml [nous] auth
	State     string `json:"state"`
	Message   string `json:"message,omitempty"`
	PlanLimit string `json:"plan_limit,omitempty"` // "Nous plan limit reached; resets at ..."
	ResetsAt  string `json:"resets_at,omitempty"`  // RFC 3339, when the plan window ends
}

// OverlordReport is the overlord's Nous state from vault metadata and the refresher's state (no secret is read).
// nil when nothing about Nous is recorded.
func OverlordReport(v *vault.Vault, mode, refresherState string) *Report {
	if v == nil {
		return nil
	}
	if mode == "" {
		mode = ModeSubscription
	}
	r := &Report{Mode: mode}
	lead := ""
	if mode != ModeAPIKey {
		lead = SignInAgainMessage + ". "
	}
	switch {
	case onKey(v):
		r.State, r.Message = StateFallback, lead+FallbackMessage
	case stoppedNoKey(v):
		r.State, r.Message = StateStopped, lead+NoKeyMessage
	case refresherState == StateExpired:
		r.State, r.Message = StateExpired, SignInAgainMessage
	case SignedIn(v):
		r.State = StateSignedIn
	case recorded(v, SecretAccess):
		r.State = StateSignedOut
	default:
		return nil
	}
	return r
}

// MinionReport is a minion's Nous state: the key the overlord pushed (fallback), else MinionState (signed in or
// waiting for the overlord). nil when the minion never had a Nous token. It reads the stored expiry: background only.
func MinionReport(v *vault.Vault, now time.Time) *Report {
	if v == nil {
		return nil
	}
	if onKey(v) {
		return &Report{State: StateFallback, Message: FallbackMessage}
	}
	if !recorded(v, SecretAccess) && !recorded(v, SecretExpiresAt) {
		return nil
	}
	st, msg := MinionState(v, now)
	return &Report{State: st, Message: msg}
}

// PlanLimitLine is the plain plan-limit line.
func PlanLimitLine(until time.Time) string {
	return "Nous plan limit reached; resets at " + until.UTC().Format("2006-01-02 15:04") + " UTC"
}

// WithPlan adds the plan-limit line to r (a new Report when r is nil).
func (r *Report) WithPlan(until time.Time) *Report {
	if r == nil {
		r = &Report{State: StatePlanLimit}
	}
	out := *r
	out.PlanLimit, out.ResetsAt = PlanLimitLine(until), until.UTC().Format(time.RFC3339)
	return &out
}

// LedgerQuery is the indexed ledger read (ledger.Writer.Query).
type LedgerQuery interface {
	Query(ctx context.Context, f ledger.QueryFilter) (ledger.QueryResult, error)
}

// planPages bounds one Scan (each page is one indexed read of at most ledger.DefaultMaxQueryLimit events).
const planPages = 20

// PlanWatch follows K3's pool through the fallback events it appends (budget.Pool.bench: from "<provider>:<secret>",
// reason starting with the kind, until) and remembers the latest Nous plan window. Scan runs in the background;
// Active only reads memory.
type PlanWatch struct {
	Ledger   LedgerQuery
	Provider string // "" -> PlanProvider

	mu    sync.Mutex
	after int64
	began bool
	until time.Time
}

// Scan reads the fallback events appended since the last Scan (the first one looks back budget.MaxPlanCooldown, the
// longest a plan window lasts, so a core restart finds a window still in force).
func (p *PlanWatch) Scan(ctx context.Context, now time.Time) error {
	if p == nil || p.Ledger == nil {
		return nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	f := ledger.QueryFilter{Types: []string{events.KindFallback}, AfterSeq: p.after, Limit: ledger.DefaultMaxQueryLimit}
	if !p.began {
		since := now.Add(-budget.MaxPlanCooldown)
		f.Since = &since
	}
	provider := p.Provider
	if provider == "" {
		provider = PlanProvider
	}
	for range planPages {
		res, err := p.Ledger.Query(ctx, f)
		if err != nil {
			return err
		}
		for _, e := range res.Events {
			p.after = max(p.after, e.Seq)
			if until, ok := planUntil(e, provider); ok {
				p.until = until // the newest plan window wins
			}
		}
		p.began = true
		if !res.HasMore {
			return nil
		}
		f.AfterSeq = p.after
	}
	return nil
}

func planUntil(e ledger.Event, provider string) (time.Time, bool) {
	var pl struct {
		From   string `json:"from"`
		Reason string `json:"reason"`
		Until  string `json:"until"`
	}
	if len(e.Payload) == 0 || json.Unmarshal(e.Payload, &pl) != nil {
		return time.Time{}, false
	}
	if !strings.HasPrefix(pl.From, provider+":") || !strings.HasPrefix(pl.Reason, budget.KindPlanWindow) {
		return time.Time{}, false
	}
	t, err := time.Parse(time.RFC3339, pl.Until)
	return t, err == nil
}

// Active is the end of the Nous plan window in force at now.
func (p *PlanWatch) Active(now time.Time) (time.Time, bool) {
	if p == nil {
		return time.Time{}, false
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.until.IsZero() || !now.Before(p.until) {
		return time.Time{}, false
	}
	return p.until, true
}
