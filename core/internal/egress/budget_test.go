package egress_test

// T041: budget stop gate and credential pool on net.request, with the fake TLS upstream of egress_test.go.

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/egress"
	"trellis.dev/core/internal/ledger"
)

const modelProfiles = `
[profile.model]
base_url = "https://api.trellis.internal/base"
secret = "anthropic"
header = "x-api-key"
agents = ["coder"]
model = true
provider = "anthropic"
pool = ["a", "b"]

[profile.web]
base_url = "https://web.trellis.internal"
agents = ["coder"]
`

type fakeClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *fakeClock) Now() time.Time      { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *fakeClock) Add(d time.Duration) { c.mu.Lock(); c.t = c.t.Add(d); c.mu.Unlock() }

func errBody(t *testing.T, resp *http.Response) map[string]any {
	t.Helper()
	defer resp.Body.Close()
	var m struct {
		Error map[string]any `json:"error"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&m); err != nil {
		t.Fatal(err)
	}
	return m.Error
}

func (e *env) usage(agent string, cost float64) {
	p, _ := json.Marshal(map[string]any{"provider": "anthropic", "model": "m", "lane": "main", "input": 1, "output": 1,
		"cache_read": 0, "cache_write": 0, "cost": cost, "billed": true})
	if _, err := e.ledger.Append(context.Background(), []ledger.Event{{Kind: "usage", AgentID: agent, Principal: "agent:" + agent,
		Sensitivity: ledger.SensitivityInternal, Payload: p}}); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) kinds(kind string) []map[string]any {
	evs, _ := e.ledger.Read(0, 0)
	var out []map[string]any
	for _, ev := range evs {
		if ev.Kind == kind {
			var m map[string]any
			_ = json.Unmarshal(ev.Payload, &m)
			out = append(out, m)
		}
	}
	return out
}

func TestBudgetGateStopsModelCallsOnly(t *testing.T) {
	release := make(chan struct{})
	e := newEnv(t, "agent:coder", modelProfiles, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("slow") == "1" {
			w.WriteHeader(200)
			w.(http.Flusher).Flush()
			<-release
		}
		_, _ = io.WriteString(w, "ok")
	})
	e.vault.values["node/anthropic.a"] = testSecret
	e.vault.values["node/anthropic.b"] = testSecret + "B"
	e.h.Refresh()
	b, err := budget.Open(e.ledger, budget.Options{Config: budget.Config{Agents: map[string]float64{"coder": 0.10}}})
	if err != nil {
		t.Fatal(err)
	}
	e.h.Budget = b

	resp := e.do("POST", "/egress/model/v1/messages", nil, "{}")
	if resp.StatusCode != 200 {
		t.Fatalf("status %d", resp.StatusCode)
	}
	resp.Body.Close()
	e.usage("coder", 0.09)
	// A slow call in flight while the stop lands is not cancelled.
	slow := e.do("POST", "/egress/model/v1/messages?slow=1", nil, "{}")
	if slow.StatusCode != 200 {
		t.Fatalf("slow status %d", slow.StatusCode)
	}
	e.usage("coder", 0.02) // this call crossed 100 percent and completed
	resp = e.do("POST", "/egress/model/v1/messages", nil, "{}")
	if resp.StatusCode != http.StatusPaymentRequired {
		t.Fatalf("status %d, want 402", resp.StatusCode)
	}
	eb := errBody(t, resp)
	det, _ := eb["details"].(map[string]any)
	bud, _ := det["budget"].(map[string]any)
	if eb["code"] != "E_CAP_REACHED" || bud["period"] != "day" || bud["spent_usd"] != 0.11 || bud["limit_usd"] != 0.1 {
		t.Fatalf("error %v", eb)
	}
	hits := e.hits.Load()
	close(release)
	if body, err := io.ReadAll(slow.Body); err != nil || string(body) != "ok" {
		t.Fatalf("in-flight call body %q %v", body, err)
	}
	slow.Body.Close()
	// Non-model requests are never gated.
	resp = e.do("GET", "/egress/web/page", nil, "")
	if resp.StatusCode != 200 {
		t.Fatalf("web status %d", resp.StatusCode)
	}
	resp.Body.Close()
	if e.hits.Load() != hits+1 {
		t.Fatalf("upstream hits %d, want %d (refused call must not reach upstream)", e.hits.Load(), hits+1)
	}
	states := e.kinds("budget_state")
	if len(states) != 2 || states[0]["state"] != "warning" || states[1]["state"] != "stopped" {
		t.Fatalf("budget_state %v", states)
	}
}

func TestCredentialPoolRotatesAndCoolsDown(t *testing.T) {
	var mu sync.Mutex
	var keys []string
	limited := map[string]string{} // key -> Retry-After
	e := newEnv(t, "agent:coder", modelProfiles, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		k := r.Header.Get("X-Api-Key")
		keys = append(keys, k)
		ra, lim := limited[k]
		mu.Unlock()
		if lim {
			w.Header().Set("Retry-After", ra)
			w.WriteHeader(429)
			_, _ = io.WriteString(w, `{"error":{"type":"rate_limit_error"}}`)
			return
		}
		_, _ = io.WriteString(w, "ok")
	})
	keyA, keyB := "sk-pool-aaaaaaaaaaaaaaaa", "sk-pool-bbbbbbbbbbbbbbbb"
	e.vault.values["node/anthropic.a"] = keyA
	e.vault.values["node/anthropic.b"] = keyB
	e.h.Refresh()
	clk := &fakeClock{t: time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)}
	e.h.Pool = &budget.Pool{Ledger: e.ledger, Now: clk.Now}

	call := func(want int) map[string]any {
		t.Helper()
		resp := e.do("POST", "/egress/model/v1/messages", map[string]string{"X-Trellis-Lane": "main"}, "{}")
		if resp.StatusCode != want {
			t.Fatalf("status %d, want %d", resp.StatusCode, want)
		}
		if want == 429 && resp.Header.Get("Content-Type") == "application/json" {
			return errBody(t, resp)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		return nil
	}
	call(200)
	call(200)
	if len(keys) != 2 || keys[0] != keyA || keys[1] != keyB {
		t.Fatalf("round robin keys %q", keys)
	}
	mu.Lock()
	limited[keyA] = "120"
	mu.Unlock()
	call(429) // provider rate-limits a; it enters cooldown for 120 s
	call(200)
	call(200)
	mu.Lock()
	if keys[3] != keyB || keys[4] != keyB {
		t.Fatalf("after cooldown keys %q, want b twice", keys)
	}
	limited[keyB] = "99999" // capped at 15 minutes
	mu.Unlock()
	call(429)
	eb := call(429) // every credential cooling down: refused before the upstream
	det, _ := eb["details"].(map[string]any)
	if eb["code"] != "E_RATE_LIMITED" || det["retry_after_s"] != float64(120) {
		t.Fatalf("all cooling: %v", eb)
	}
	if len(keys) != 6 {
		t.Fatalf("upstream saw %d calls, want 6", len(keys))
	}
	clk.Add(121 * time.Second)
	mu.Lock()
	delete(limited, keyA)
	mu.Unlock()
	call(200)
	if keys[6] != keyA {
		t.Fatalf("after a's cooldown got %q", keys[6])
	}
	fb := e.kinds("fallback")
	if len(fb) != 2 {
		t.Fatalf("fallback events %v", fb)
	}
	if fb[0]["credential"] != "anthropic.a" || fb[0]["from"] != "anthropic:anthropic.a" || fb[0]["to"] != "anthropic:anthropic.b" ||
		fb[0]["class"] != "rate_limited" || fb[0]["lane"] != "main" || fb[0]["until"] != "2026-11-21T12:02:00Z" {
		t.Fatalf("fallback[0] %v", fb[0])
	}
	if fb[1]["to"] != "" || fb[1]["until"] != "2026-11-21T12:15:00Z" {
		t.Fatalf("fallback[1] %v", fb[1])
	}
	// No secret value in any event or flight recorder line.
	evs, _ := e.ledger.Read(0, 0)
	for _, ev := range evs {
		for _, k := range []string{keyA, keyB, testSecret} {
			if strings.Contains(string(ev.Payload), k) {
				t.Fatalf("event %s carries a secret value", ev.Kind)
			}
		}
	}
	for _, line := range e.rec.Snapshot() {
		for _, k := range []string{keyA, keyB} {
			if strings.Contains(line.Text, k) {
				t.Fatalf("recorder line carries a secret value: %q", line.Text)
			}
		}
	}
}

func TestParsePoolProfile(t *testing.T) {
	ps, err := egress.Parse([]byte(modelProfiles))
	if err != nil {
		t.Fatal(err)
	}
	p := ps["model"]
	if !p.Model || p.ProviderKey() != "anthropic" || strings.Join(p.Credentials(), ",") != "anthropic.a,anthropic.b" {
		t.Fatalf("profile %+v", p)
	}
	if ps["web"].Model {
		t.Fatal("web is not a model profile")
	}
	for _, bad := range []string{
		"[profile.x]\nbase_url = \"https://h.example\"\npool = [\"a\"]\n",
		"[profile.x]\nbase_url = \"https://h.example\"\nsecret = \"s\"\nheader = \"h\"\npool = [\"A/B\"]\n",
		"[profile.x]\nbase_url = \"https://h.example\"\nmodel = maybe\n",
	} {
		if _, err := egress.Parse([]byte(bad)); err == nil {
			t.Fatalf("%q: want error", bad)
		}
	}
}
