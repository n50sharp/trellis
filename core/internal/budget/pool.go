package budget

// Credential pool (plan 005 decision 7, E20-S02 pool half): several vault secrets per provider, round
// robin, a credential that the provider rate-limits enters cooldown, recorded in a `fallback` event that
// names the credential by its secret name only, never by value.
//
// K3 (v1.1.0 core patch, docs/80-hermes-v10-reuse-for-kheira.md section 4): the cooldown is sized by the
// kind of limit. Ported from Hermes Agent (MIT, Nous Research): agent/provider_error_resets.py
// (set_reset_from_vendor_headers, _duration_string_seconds -> resetFromHeaders, DurationString),
// agent/credential_pool_errors.py (bench_kind, next_transient_strike, transient_bench_seconds ->
// ClassifyLimit, Pool.bench) and agent/error_classifier.py names_quota_exhaustion -> namesQuotaExhaustion.

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gowebpki/jcs"

	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
)

// Cooldown bounds (K3). A key the provider refuses rests by the kind of limit:
//   - KindWindow: a 429 whose Retry-After, x-ratelimit-reset-* or anthropic-ratelimit-*-reset header (or a
//     reset field in the body) names when the limit lifts: until then, never above MaxCooldown;
//   - KindQuota: a 402, or a 429 whose words say an allowance is spent (prepaid credits, quota): QuotaCooldown;
//   - KindPlanWindow: a 402 that names a plan or usage window and gives its reset time (a subscription such
//     as Nous, R190), kept apart from prepaid credits: until that reset, never above MaxPlanCooldown;
//   - KindTransient: a bare 429: TransientSteps on repeats, starting over after TransientQuiet.
//
// MaxCooldown stays the cap for what a rate-limit header says; a spent allowance (quota, plan window) is
// not a rate limit and has its own bound, since retrying it every 15 minutes is exactly the waste K3 ends.
const (
	DefaultCooldown = 30 * time.Second // first rest of a bare 429 (was a flat 60 s)
	MaxCooldown     = 15 * time.Minute
	QuotaCooldown   = time.Hour
	MaxPlanCooldown = 7 * 24 * time.Hour
	TransientQuiet  = 15 * time.Minute
)

// TransientSteps is the rest of the 1st, 2nd and 3rd-or-later bare 429 in a row on one key.
var TransientSteps = []time.Duration{DefaultCooldown, 2 * time.Minute, 5 * time.Minute}

// Kinds of a cooldown (hermes credential_pool_errors.py COOLDOWN_KIND_*, plus the plan window of R190).
const (
	KindWindow     = "window"
	KindPlanWindow = "plan_window"
	KindQuota      = "quota"
	KindTransient  = "transient"
)

// Failure is what egress saw of a refused model call: the status, the response headers and the start of
// the body (egress reads at most a few KiB; a cut body still carries the words).
type Failure struct {
	Status int
	Header http.Header
	Body   []byte
}

// Cooldown is the rest of one credential: its kind and when it ends.
type Cooldown struct {
	Kind  string
	Until time.Time
}

type strike struct {
	n  int
	at time.Time
}

// Pool selects credentials per provider. It is safe for concurrent use.
type Pool struct {
	// Ledger receives the fallback events (nil = not recorded).
	Ledger interface {
		Append(ctx context.Context, events []ledger.Event) ([]ledger.Receipt, error)
	}
	// Now is the clock (nil = time.Now).
	Now func() time.Time

	mu      sync.Mutex
	next    map[string]int      // provider -> round robin position
	until   map[string]Cooldown // provider|credential -> current cooldown
	strikes map[string]strike   // provider|credential -> bare-429 streak
}

func (p *Pool) now() time.Time {
	if p.Now != nil {
		return p.Now()
	}
	return time.Now()
}

func (p *Pool) init() {
	if p.next == nil {
		p.next, p.until, p.strikes = map[string]int{}, map[string]Cooldown{}, map[string]strike{}
	}
}

// Pick returns the next credential of provider that is not in cooldown, round robin over names. When
// every credential is cooling down it returns ok=false and the time until the first one is usable.
func (p *Pool) Pick(provider string, names []string) (name string, retryAfter time.Duration, ok bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.init()
	if len(names) == 0 {
		return "", 0, false
	}
	now := p.now()
	start := p.next[provider]
	for i := range names {
		j := (start + i) % len(names)
		if c, cooling := p.until[provider+"|"+names[j]]; cooling && now.Before(c.Until) {
			if d := c.Until.Sub(now); retryAfter == 0 || d < retryAfter {
				retryAfter = d
			}
			continue
		}
		p.next[provider] = (j + 1) % len(names)
		return names[j], 0, true
	}
	return "", retryAfter, false
}

// Cooling returns the cooldown that ends first among the credentials of provider still cooling down, so a
// refusal can say which kind of limit holds and until when; ok=false when none is cooling.
func (p *Pool) Cooling(provider string, names []string) (Cooldown, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.init()
	now := p.now()
	var best Cooldown
	for _, n := range names {
		if c, cooling := p.until[provider+"|"+n]; cooling && now.Before(c.Until) && (best.Until.IsZero() || c.Until.Before(best.Until)) {
			best = c
		}
	}
	return best, !best.Until.IsZero()
}

// Limited classifies a refused call (ClassifyLimit) and, when it is a limit, puts credential in that
// cooldown and appends the fallback event. ok=false: not a limit (auth, 5xx...), nothing recorded.
func (p *Pool) Limited(ctx context.Context, agent, lane, provider, credential string, names []string, f Failure) (Cooldown, bool, error) {
	kind, d := ClassifyLimit(f, p.now())
	if kind == "" {
		return Cooldown{}, false, nil
	}
	c, err := p.bench(ctx, agent, lane, provider, credential, names, kind, d, fmt.Sprintf("provider answered %d", f.Status))
	return c, true, err
}

// RateLimited puts credential of provider in cooldown for retryAfter (a KindWindow capped at MaxCooldown;
// <= 0: a KindTransient on the bare-429 ladder) and appends a fallback event {lane, from, to, class,
// credential, reason, until}, where to is the credential the next call will use ("" when every credential
// is cooling down) and reason starts with the kind.
func (p *Pool) RateLimited(ctx context.Context, agent, lane, provider, credential string, names []string, retryAfter time.Duration, reason string) (time.Time, error) {
	kind := KindWindow
	if retryAfter <= 0 {
		kind, retryAfter = KindTransient, 0
	}
	c, err := p.bench(ctx, agent, lane, provider, credential, names, kind, min(retryAfter, MaxCooldown), reason)
	return c.Until, err
}

// bench records the cooldown (a KindTransient takes its step from the key's streak) and the event.
func (p *Pool) bench(ctx context.Context, agent, lane, provider, credential string, names []string, kind string, d time.Duration, reason string) (Cooldown, error) {
	key := provider + "|" + credential
	p.mu.Lock()
	p.init()
	now := p.now()
	if kind == KindTransient {
		s := p.strikes[key]
		if s.n == 0 || now.Sub(s.at) > TransientQuiet {
			s.n = 0
		}
		s.n, s.at = s.n+1, now
		p.strikes[key] = s
		d = TransientSteps[min(s.n, len(TransientSteps))-1]
	}
	c := Cooldown{Kind: kind, Until: now.Add(d)}
	p.until[key] = c
	to := ""
	for i := range names {
		n := names[(p.next[provider]+i)%len(names)]
		if u, cooling := p.until[provider+"|"+n]; !cooling || !now.Before(u.Until) {
			to = n
			break
		}
	}
	p.mu.Unlock()
	if lane == "" {
		lane = "main"
	}
	if p.Ledger == nil {
		return c, nil
	}
	// The event's fields are fixed (events.go); the kind leads the free-text reason.
	why := kind
	if reason != "" {
		why += ": " + reason
	}
	payload := map[string]any{"lane": lane, "from": provider + ":" + credential, "to": "", "class": "rate_limited",
		"credential": credential, "until": c.Until.UTC().Format(time.RFC3339), "reason": why}
	if to != "" {
		payload["to"] = provider + ":" + to
	}
	raw, err := json.Marshal(payload)
	if err == nil {
		raw, err = jcs.Transform(raw)
	}
	if err != nil {
		return c, fmt.Errorf("pool: encode fallback: %w", err)
	}
	ev := ledger.Event{Kind: events.KindFallback, Principal: Principal, Sensitivity: ledger.SensitivityInternal, Payload: raw,
		AgentID: AgentID(agent)}
	if _, err := p.Ledger.Append(context.WithoutCancel(ctx), []ledger.Event{ev}); err != nil {
		return c, fmt.Errorf("pool: append fallback: %w", err)
	}
	return c, nil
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

// ClassifyLimit says which kind of limit a refused model call hit and how long its key should rest
// (hermes credential_pool_errors.py bench_kind). after is 0 for KindTransient: the pool picks the step
// from the key's streak. kind "" means the failure is not a limit (auth, 5xx...): no cooldown.
func ClassifyLimit(f Failure, now time.Time) (kind string, after time.Duration) {
	if f.Status != http.StatusPaymentRequired && f.Status != http.StatusTooManyRequests {
		return "", 0
	}
	text := strings.ToLower(string(f.Body))
	reset := resetFromHeaders(f.Header, now)
	if reset <= 0 {
		reset = resetFromBody(f.Body, now)
	}
	if f.Status == http.StatusPaymentRequired {
		if reset > 0 && containsAny(text, planWindowWords) {
			return KindPlanWindow, min(reset, MaxPlanCooldown)
		}
		return KindQuota, QuotaCooldown // prepaid credits: a reset header on a 402 is not trusted to free them
	}
	if reset > 0 {
		return KindWindow, min(reset, MaxCooldown)
	}
	if namesQuotaExhaustion(text) {
		return KindQuota, QuotaCooldown
	}
	return KindTransient, 0
}

// vendorResetHeaders are read after Retry-After, first hit wins (hermes _VENDOR_RESET_HEADERS): OpenAI's
// per-bucket durations ("6m0s") and Anthropic's per-bucket ISO-8601 times.
var vendorResetHeaders = []string{
	"x-ratelimit-reset-requests", "x-ratelimit-reset-tokens",
	"anthropic-ratelimit-requests-reset", "anthropic-ratelimit-tokens-reset",
}

// resetFromHeaders is the time until the limit lifts as the headers say it; 0 when none names a future time.
func resetFromHeaders(h http.Header, now time.Time) time.Duration {
	if h == nil {
		return 0
	}
	if d := ParseRetryAfter(h.Get("Retry-After"), now); d > 0 {
		return d
	}
	for _, name := range vendorResetHeaders {
		v := strings.TrimSpace(h.Get(name))
		if v == "" {
			continue
		}
		if d, ok := DurationString(v); ok && d > 0 {
			return d
		}
		if t, ok := parseInstant(v); ok && t.After(now) {
			return t.Sub(now)
		}
	}
	return 0
}

// resetFromBody reads the reset fields a provider puts in its error body (hermes _RESET_FIELDS), at the top
// level or under "error": seconds from now (resets_in_seconds, retry_after) or an instant (resets_at,
// reset_at, retry_until: ISO-8601 or epoch seconds/ms; resets_at_ms: epoch ms).
func resetFromBody(body []byte, now time.Time) time.Duration {
	var top map[string]any
	if json.Unmarshal(body, &top) != nil {
		return 0
	}
	holders := []map[string]any{top}
	if inner, ok := top["error"].(map[string]any); ok {
		holders = append(holders, inner)
	}
	for _, m := range holders {
		for _, k := range []string{"resets_in_seconds", "retry_after"} {
			if s, ok := number(m[k]); ok && s > 0 {
				return time.Duration(s * float64(time.Second))
			}
		}
		for _, k := range []string{"resets_at", "reset_at", "retry_until", "resets_at_ms"} {
			var t time.Time
			var ok bool
			switch v := m[k].(type) {
			case string:
				t, ok = parseInstant(v)
			case float64:
				t, ok = epoch(v)
			}
			if ok && t.After(now) {
				return t.Sub(now)
			}
		}
	}
	return 0
}

func number(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		return x, true
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(x), 64)
		return f, err == nil
	}
	return 0, false
}

// epoch reads epoch seconds, or milliseconds when the number is that large (hermes _parse_absolute_timestamp).
func epoch(f float64) (time.Time, bool) {
	if f <= 0 || math.IsInf(f, 0) || math.IsNaN(f) {
		return time.Time{}, false
	}
	if f > 1e12 {
		return time.UnixMilli(int64(f)), true
	}
	return time.Unix(0, int64(f*1e9)), true
}

func parseInstant(v string) (time.Time, bool) {
	v = strings.TrimSpace(v)
	if f, err := strconv.ParseFloat(v, 64); err == nil {
		return epoch(f)
	}
	if t, err := time.Parse(time.RFC3339Nano, v); err == nil {
		return t, true
	}
	return time.Time{}, false
}

var durationPart = regexp.MustCompile(`(\d+(?:\.\d+)?)(ms|h|m|s)`)

var durationUnit = map[string]time.Duration{"h": time.Hour, "m": time.Minute, "s": time.Second, "ms": time.Millisecond}

// DurationString reads OpenAI's relative reset windows ("6m0s", "1.5s", "20ms", "1h2m3s", or a bare number
// of seconds); ok=false for anything else (hermes provider_error_resets.py _duration_string_seconds).
func DurationString(v string) (time.Duration, bool) {
	raw := strings.ToLower(strings.TrimSpace(v))
	if raw == "" {
		return 0, false
	}
	if f, err := strconv.ParseFloat(raw, 64); err == nil {
		if f < 0 || math.IsInf(f, 0) || math.IsNaN(f) {
			return 0, false
		}
		return time.Duration(f * float64(time.Second)), true
	}
	parts := durationPart.FindAllStringSubmatch(raw, -1)
	if len(parts) == 0 {
		return 0, false
	}
	var joined strings.Builder
	var d time.Duration
	for _, p := range parts {
		joined.WriteString(p[0])
		n, _ := strconv.ParseFloat(p[1], 64)
		d += time.Duration(math.Round(n * float64(durationUnit[p[2]])))
	}
	if joined.String() != raw {
		return 0, false
	}
	return d, true
}

// Word lists from hermes agent/error_classifier.py (lowercased substrings). planWindowWords is ours: a 402
// that names an included-usage or plan window (Nous "usage_window_and_credits_exhausted", R190).
var (
	planWindowWords = []string{
		"usage_window", "usage window", "included usage", "plan limit", "plan window", "subscription",
		"daily limit", "daily quota", "weekly limit", "weekly usage limit", "monthly limit", "tokens per day",
		"session usage limit",
	}
	overloadedWords = []string{
		"overloaded", "server overload", "server_overload", "at capacity", "over capacity",
		"temporarily unavailable. please try again in a moment.",
	}
	accountWallWords = []string{
		// _BILLING_PATTERNS
		"insufficient credits", "insufficient_quota", "insufficient balance", "credit balance",
		"credits exhausted", "credits have been exhausted", "requires available credits",
		"account balance is too low", "no usable credits", "top up your credits", "payment required",
		"billing hard limit", "exceeded your current quota", "account is deactivated", "plan does not include",
		"out of extra usage", "out of funds", "run out of funds", "balance_depleted", "insufficient funds",
		"can only afford", "budget limit exceeded", "hard billing limit",
		// _QUOTA_WINDOW_PATTERNS
		"tokens per day", "daily limit", "daily quota", "weekly usage limit", "weekly limit",
		"reached your session usage limit", "quota exceeded", "quota_exceeded", "upgrade for higher limits",
		// _ACCOUNT_WALL_PATTERNS extras
		"key limit exceeded", "spending limit", "budget limit", "requires a subscription", "upgrade for access",
	}
	usageLimitWords = []string{"usage limit", "quota", "limit exceeded", "key limit exceeded"}
	rateLimitWords  = []string{
		"rate limit", "rate_limit", "too many requests", "throttled", "requests per minute", "tokens per minute",
		"requests per day", "try again in", "please retry after", "resource exhausted", "resource_exhausted",
		"rate increased too quickly", "throttlingexception", "too many concurrent requests", "throttling",
	}
)

func containsAny(text string, words []string) bool {
	for _, w := range words {
		if strings.Contains(text, w) {
			return true
		}
	}
	return false
}

// namesQuotaExhaustion says whether lowercased error text says an allowance (credits, quota, spend) is spent
// rather than a momentary throttle (hermes error_classifier.py names_quota_exhaustion).
func namesQuotaExhaustion(text string) bool {
	if text == "" || containsAny(text, overloadedWords) {
		return false
	}
	if strings.Contains(text, "usage_limit_reached") || containsAny(text, accountWallWords) {
		return true
	}
	return containsAny(text, usageLimitWords) && !containsAny(text, rateLimitWords)
}
