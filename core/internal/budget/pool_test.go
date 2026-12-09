package budget

// K3 (v1.1.0 core patch, docs/80 section 4): a failing model key rests by the kind of limit, not a flat
// minute. Table tests for the classifier and the pool's bare-429 ladder.

import (
	"context"
	"net/http"
	"testing"
	"time"
)

var t0 = time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)

func hdr(kv ...string) http.Header {
	h := http.Header{}
	for i := 0; i+1 < len(kv); i += 2 {
		h.Set(kv[i], kv[i+1])
	}
	return h
}

func TestDurationString(t *testing.T) {
	for in, want := range map[string]time.Duration{
		"6m0s": 6 * time.Minute, "1.5s": 1500 * time.Millisecond, "20ms": 20 * time.Millisecond,
		"1h2m3s": time.Hour + 2*time.Minute + 3*time.Second, "42": 42 * time.Second, " 7S ": 7 * time.Second,
	} {
		if got, ok := DurationString(in); !ok || got != want {
			t.Errorf("DurationString(%q) = %v %v, want %v", in, got, ok, want)
		}
	}
	for _, bad := range []string{"", "6m0x", "soon", "2026-12-09T12:00:00Z", "m"} {
		if got, ok := DurationString(bad); ok {
			t.Errorf("DurationString(%q) = %v, want not ok", bad, got)
		}
	}
}

func TestClassifyLimit(t *testing.T) {
	iso := t0.Add(90 * time.Second).Format(time.RFC3339)
	nousBody := `{"error":{"code":"usage_window_and_credits_exhausted","message":"Your included usage for today is used up and you have no top-up credits.","resets_at":"` +
		t0.Add(6*time.Hour).Format(time.RFC3339) + `"}}`
	cases := []struct {
		name  string
		f     Failure
		kind  string
		after time.Duration // 0 for transient: the pool picks the ladder step
	}{
		{"retry-after seconds", Failure{Status: 429, Header: hdr("Retry-After", "45")}, KindWindow, 45 * time.Second},
		{"retry-after http date", Failure{Status: 429, Header: hdr("Retry-After", t0.Add(2*time.Minute).Format(http.TimeFormat))}, KindWindow, 2 * time.Minute},
		{"openai tokens reset", Failure{Status: 429, Header: hdr("x-ratelimit-reset-tokens", "6m0s")}, KindWindow, 6 * time.Minute},
		{"openai requests reset", Failure{Status: 429, Header: hdr("x-ratelimit-reset-requests", "1.5s")}, KindWindow, 1500 * time.Millisecond},
		{"anthropic requests reset iso", Failure{Status: 429, Header: hdr("anthropic-ratelimit-requests-reset", iso)}, KindWindow, 90 * time.Second},
		{"anthropic tokens reset iso", Failure{Status: 429, Header: hdr("anthropic-ratelimit-tokens-reset", iso)}, KindWindow, 90 * time.Second},
		{"retry-after wins over vendor", Failure{Status: 429, Header: hdr("Retry-After", "10", "x-ratelimit-reset-tokens", "6m0s")}, KindWindow, 10 * time.Second},
		{"past reset is ignored", Failure{Status: 429, Header: hdr("anthropic-ratelimit-requests-reset", t0.Add(-time.Minute).Format(time.RFC3339))}, KindTransient, 0},
		{"window capped at MaxCooldown", Failure{Status: 429, Header: hdr("Retry-After", "99999")}, KindWindow, MaxCooldown},
		{"body reset field", Failure{Status: 429, Body: []byte(`{"error":{"message":"slow down","resets_in_seconds":20}}`)}, KindWindow, 20 * time.Second},
		{"bare 429", Failure{Status: 429, Body: []byte(`{"error":{"type":"rate_limit_error","message":"Rate limit exceeded"}}`)}, KindTransient, 0},
		{"429 overloaded", Failure{Status: 429, Body: []byte(`{"error":{"message":"quota fine, server is overloaded"}}`)}, KindTransient, 0},
		{"429 quota wording", Failure{Status: 429, Body: []byte(`{"error":{"code":"insufficient_quota","message":"You exceeded your current quota, please check your plan and billing details."}}`)}, KindQuota, QuotaCooldown},
		{"429 credits wording", Failure{Status: 429, Body: []byte(`{"error":"Insufficient credits"}`)}, KindQuota, QuotaCooldown},
		{"402 prepaid credits", Failure{Status: 402, Body: []byte(`{"error":{"message":"Payment required: insufficient credits"}}`)}, KindQuota, QuotaCooldown},
		{"402 empty body", Failure{Status: 402}, KindQuota, QuotaCooldown},
		{"402 credits with retry-after stays quota", Failure{Status: 402, Header: hdr("Retry-After", "30"), Body: []byte(`{"error":"insufficient credits"}`)}, KindQuota, QuotaCooldown},
		{"402 plan window body reset", Failure{Status: 402, Body: []byte(nousBody)}, KindPlanWindow, 6 * time.Hour},
		{"402 plan window header reset", Failure{Status: 402, Header: hdr("Retry-After", "7200"), Body: []byte(`{"error":{"message":"Your plan's daily limit is reached"}}`)}, KindPlanWindow, 2 * time.Hour},
		{"402 plan window without reset is quota", Failure{Status: 402, Body: []byte(`{"error":{"code":"usage_window_and_credits_exhausted","message":"It resets later."}}`)}, KindQuota, QuotaCooldown},
		{"402 plan window capped", Failure{Status: 402, Header: hdr("Retry-After", "99999999"), Body: []byte(`{"error":{"message":"usage window spent"}}`)}, KindPlanWindow, MaxPlanCooldown},
		{"500 is not a limit", Failure{Status: 500, Header: hdr("Retry-After", "5")}, "", 0},
		{"401 is not a limit", Failure{Status: 401, Body: []byte(`{"error":"insufficient credits"}`)}, "", 0},
	}
	for _, c := range cases {
		kind, after := ClassifyLimit(c.f, t0)
		if kind != c.kind || after != c.after {
			t.Errorf("%s: got %q %v, want %q %v", c.name, kind, after, c.kind, c.after)
		}
	}
}

func TestPoolCooldownByKind(t *testing.T) {
	clk := t0
	p := &Pool{Now: func() time.Time { return clk }}
	names := []string{"a", "b"}
	ctx := context.Background()
	limit := func(cred string, f Failure) Cooldown {
		t.Helper()
		cd, ok, err := p.Limited(ctx, "", "main", "anthropic", cred, names, f)
		if err != nil || !ok {
			t.Fatalf("Limited(%s): ok=%v err=%v", cred, ok, err)
		}
		return cd
	}
	bare := Failure{Status: 429}

	// Bare 429 ladder on one key: 30 s, 2 min, 5 min, 5 min.
	for i, want := range []time.Duration{30 * time.Second, 2 * time.Minute, 5 * time.Minute, 5 * time.Minute} {
		cd := limit("a", bare)
		if cd.Kind != KindTransient || cd.Until.Sub(clk) != want {
			t.Fatalf("strike %d: %+v, want transient %v", i+1, cd, want)
		}
		clk = clk.Add(time.Minute) // a repeat inside the 15 quiet minutes
	}
	// Another key keeps its own ladder.
	if cd := limit("b", bare); cd.Until.Sub(clk) != 30*time.Second {
		t.Fatalf("b first strike %+v", cd)
	}
	// 15 quiet minutes start the ladder over; 14 do not.
	clk = clk.Add(14 * time.Minute)
	if cd := limit("b", bare); cd.Until.Sub(clk) != 2*time.Minute {
		t.Fatalf("b after 14 quiet min %+v, want 2 min", cd)
	}
	clk = clk.Add(15*time.Minute + time.Second)
	if cd := limit("a", bare); cd.Until.Sub(clk) != 30*time.Second {
		t.Fatalf("a after 15 quiet min %+v, want 30 s", cd)
	}

	// Quota: one hour, above MaxCooldown on purpose (a spent allowance).
	clk = clk.Add(time.Hour)
	if cd := limit("a", Failure{Status: 402}); cd.Kind != KindQuota || cd.Until.Sub(clk) != time.Hour {
		t.Fatalf("quota %+v", cd)
	}
	// Window: until the header's reset, capped at MaxCooldown.
	if cd := limit("b", Failure{Status: 429, Header: hdr("Retry-After", "99999")}); cd.Kind != KindWindow || cd.Until.Sub(clk) != MaxCooldown {
		t.Fatalf("window cap %+v", cd)
	}
	// Both keys cooling: Pick refuses with the soonest end, Cooling names its kind and time.
	if _, wait, ok := p.Pick("anthropic", names); ok || wait != MaxCooldown {
		t.Fatalf("Pick while both cool: ok=%v wait=%v", ok, wait)
	}
	cd, cooling := p.Cooling("anthropic", names)
	if !cooling || cd.Kind != KindWindow || !cd.Until.Equal(clk.Add(MaxCooldown)) {
		t.Fatalf("Cooling %+v %v", cd, cooling)
	}
	clk = clk.Add(MaxCooldown)
	if cd, cooling := p.Cooling("anthropic", names); !cooling || cd.Kind != KindQuota {
		t.Fatalf("Cooling after b's window %+v %v", cd, cooling)
	}
	if name, _, ok := p.Pick("anthropic", names); !ok || name != "b" {
		t.Fatalf("Pick after b's window: %q %v", name, ok)
	}
	clk = clk.Add(time.Hour)
	if _, cooling := p.Cooling("anthropic", names); cooling {
		t.Fatal("still cooling after the quota hour")
	}

	// Not a limit: no cooldown recorded.
	if _, ok, err := p.Limited(ctx, "", "main", "anthropic", "a", names, Failure{Status: 503}); ok || err != nil {
		t.Fatalf("503: ok=%v err=%v", ok, err)
	}
}

func TestRateLimitedKeepsWindowAndLadder(t *testing.T) {
	clk := t0
	p := &Pool{Now: func() time.Time { return clk }}
	until, err := p.RateLimited(context.Background(), "", "", "x", "a", []string{"a"}, 0, "")
	if err != nil || until.Sub(clk) != DefaultCooldown || DefaultCooldown != 30*time.Second {
		t.Fatalf("no retry-after: %v %v (DefaultCooldown %v)", until, err, DefaultCooldown)
	}
	until, _ = p.RateLimited(context.Background(), "", "", "x", "a", []string{"a"}, time.Hour, "")
	if until.Sub(clk) != MaxCooldown {
		t.Fatalf("retry-after above cap: %v", until.Sub(clk))
	}
	if cd, _ := p.Cooling("x", []string{"a"}); cd.Kind != KindWindow {
		t.Fatalf("kind %+v", cd)
	}
}
