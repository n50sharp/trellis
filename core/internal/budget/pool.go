package budget

// Credential pool (plan 005 decision 7, E20-S02 pool half): several vault secrets per provider, round
// robin, a credential that the provider rate-limits enters cooldown, recorded in a `fallback` event that
// names the credential by its secret name only, never by value.

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gowebpki/jcs"

	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
)

// Cooldown bounds: a rate-limited credential rests DefaultCooldown, or the provider's Retry-After up to
// MaxCooldown.
const (
	DefaultCooldown = 60 * time.Second
	MaxCooldown     = 15 * time.Minute
)

// Pool selects credentials per provider. It is safe for concurrent use.
type Pool struct {
	// Ledger receives the fallback events (nil = not recorded).
	Ledger interface {
		Append(ctx context.Context, events []ledger.Event) ([]ledger.Receipt, error)
	}
	// Now is the clock (nil = time.Now).
	Now func() time.Time

	mu    sync.Mutex
	next  map[string]int       // provider -> round robin position
	until map[string]time.Time // provider|credential -> end of cooldown
}

func (p *Pool) now() time.Time {
	if p.Now != nil {
		return p.Now()
	}
	return time.Now()
}

// Pick returns the next credential of provider that is not in cooldown, round robin over names. When
// every credential is cooling down it returns ok=false and the time until the first one is usable.
func (p *Pool) Pick(provider string, names []string) (name string, retryAfter time.Duration, ok bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.next == nil {
		p.next, p.until = map[string]int{}, map[string]time.Time{}
	}
	if len(names) == 0 {
		return "", 0, false
	}
	now := p.now()
	start := p.next[provider]
	for i := range names {
		j := (start + i) % len(names)
		if u, cooling := p.until[provider+"|"+names[j]]; cooling && now.Before(u) {
			if d := u.Sub(now); retryAfter == 0 || d < retryAfter {
				retryAfter = d
			}
			continue
		}
		p.next[provider] = (j + 1) % len(names)
		return names[j], 0, true
	}
	return "", retryAfter, false
}

// RateLimited puts credential of provider in cooldown for retryAfter (<= 0: DefaultCooldown, capped at
// MaxCooldown) and appends a fallback event {lane, from, to, class, credential, reason, until}, where to
// is the credential the next call will use ("" when every credential is cooling down).
func (p *Pool) RateLimited(ctx context.Context, agent, lane, provider, credential string, names []string, retryAfter time.Duration, reason string) (time.Time, error) {
	if retryAfter <= 0 {
		retryAfter = DefaultCooldown
	}
	if retryAfter > MaxCooldown {
		retryAfter = MaxCooldown
	}
	p.mu.Lock()
	if p.next == nil {
		p.next, p.until = map[string]int{}, map[string]time.Time{}
	}
	now := p.now()
	until := now.Add(retryAfter)
	p.until[provider+"|"+credential] = until
	to := ""
	for i := range names {
		n := names[(p.next[provider]+i)%len(names)]
		if u, cooling := p.until[provider+"|"+n]; !cooling || !now.Before(u) {
			to = n
			break
		}
	}
	p.mu.Unlock()
	if lane == "" {
		lane = "main"
	}
	if p.Ledger == nil {
		return until, nil
	}
	payload := map[string]any{"lane": lane, "from": provider + ":" + credential, "to": "", "class": "rate_limited",
		"credential": credential, "until": until.UTC().Format(time.RFC3339)}
	if to != "" {
		payload["to"] = provider + ":" + to
	}
	if reason != "" {
		payload["reason"] = reason
	}
	raw, err := json.Marshal(payload)
	if err == nil {
		raw, err = jcs.Transform(raw)
	}
	if err != nil {
		return until, fmt.Errorf("pool: encode fallback: %w", err)
	}
	ev := ledger.Event{Kind: events.KindFallback, Principal: Principal, Sensitivity: ledger.SensitivityInternal, Payload: raw,
		AgentID: AgentID(agent)}
	if _, err := p.Ledger.Append(context.WithoutCancel(ctx), []ledger.Event{ev}); err != nil {
		return until, fmt.Errorf("pool: append fallback: %w", err)
	}
	return until, nil
}

// ParseRetryAfter reads a Retry-After header (delta seconds or an HTTP date); 0 when absent or invalid.
func ParseRetryAfter(v string, now time.Time) time.Duration {
	v = strings.TrimSpace(v)
	if v == "" {
		return 0
	}
	if s, err := strconv.Atoi(v); err == nil && s > 0 {
		return time.Duration(s) * time.Second
	}
	if t, err := time.Parse(time.RFC1123, v); err == nil && t.After(now) {
		return t.Sub(now)
	}
	return 0
}
