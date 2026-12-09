package egress_test

// K3 (v1.1.0 core patch): egress hands the status, headers and the start of the body of a failed model
// call to the credential pool, which rests the key by the kind of limit. The client still gets the
// provider's whole error body.

import (
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/budget"
)

func TestCredentialCooldownByKind(t *testing.T) {
	type reply struct {
		status int
		hdr    map[string]string
		body   string
	}
	var mu sync.Mutex
	var keys []string
	replies := map[string]reply{} // key -> failing reply
	e := newEnv(t, "agent:coder", modelProfiles, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		k := r.Header.Get("X-Api-Key")
		keys = append(keys, k)
		rp, fail := replies[k]
		mu.Unlock()
		if fail {
			for h, v := range rp.hdr {
				w.Header().Set(h, v)
			}
			w.WriteHeader(rp.status)
			_, _ = io.WriteString(w, rp.body)
			return
		}
		_, _ = io.WriteString(w, "ok")
	})
	keyA, keyB := "sk-pool-aaaaaaaaaaaaaaaa", "sk-pool-bbbbbbbbbbbbbbbb"
	e.vault.values["node/anthropic.a"] = keyA
	e.vault.values["node/anthropic.b"] = keyB
	e.h.Refresh()
	clk := &fakeClock{t: time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)}
	e.h.Pool = &budget.Pool{Ledger: e.ledger, Now: clk.Now}

	call := func(want int) (string, map[string]any) {
		t.Helper()
		resp := e.do("POST", "/egress/model/v1/messages", map[string]string{"X-Trellis-Lane": "main"}, "{}")
		if resp.StatusCode != want {
			t.Fatalf("status %d, want %d", resp.StatusCode, want)
		}
		if resp.Header.Get("Content-Type") == "application/json" { // our own refusal, not the provider's reply
			return "", errBody(t, resp)
		}
		raw, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		return string(raw), nil
	}

	// a: prepaid credits spent (402) -> one hour; the client still reads the provider's full body.
	quotaBody := `{"error":{"message":"insufficient credits` + strings.Repeat(" ", 40000) + `top up"}}`
	mu.Lock()
	replies[keyA] = reply{402, nil, quotaBody}
	mu.Unlock()
	if got, _ := call(402); got != quotaBody {
		t.Fatalf("402 body cut: %d bytes, want %d", len(got), len(quotaBody))
	}
	// b: bare 429 -> 30 s.
	mu.Lock()
	replies[keyB] = reply{429, nil, `{"error":{"type":"rate_limit_error","message":"Rate limit exceeded"}}`}
	mu.Unlock()
	call(429)
	// Both cooling: refused before the upstream, with the soonest end, its kind and its time.
	_, eb := call(429)
	det, _ := eb["details"].(map[string]any)
	if eb["code"] != "E_RATE_LIMITED" || det["retry_after_s"] != float64(30) || det["cooldown_kind"] != budget.KindTransient ||
		det["cooldown_until"] != "2026-12-09T12:00:30Z" {
		t.Fatalf("all cooling: %v", eb)
	}
	if len(keys) != 2 {
		t.Fatalf("upstream saw %d calls, want 2", len(keys))
	}
	// After 30 s b is back; a quota still holds at 59 min.
	clk.Add(31 * time.Second)
	mu.Lock()
	delete(replies, keyB)
	mu.Unlock()
	if got, _ := call(200); got != "ok" || keys[2] != keyB {
		t.Fatalf("after b's 30 s: %q keys %q", got, keys)
	}
	clk.Add(58 * time.Minute)
	call(200)
	if keys[3] != keyB {
		t.Fatalf("a used inside its quota hour: %q", keys)
	}
	// b: an OpenAI-style token window of 6 minutes.
	mu.Lock()
	replies[keyB] = reply{429, map[string]string{"X-Ratelimit-Reset-Tokens": "6m0s"}, `{"error":"slow"}`}
	mu.Unlock()
	call(429)
	_, eb = call(429)
	det, _ = eb["details"].(map[string]any)
	if det["cooldown_kind"] != budget.KindQuota { // a's hour ends first (in 89 s), then b's 6 min window
		t.Fatalf("soonest cooldown: %v", eb)
	}

	fb := e.kinds("fallback")
	if len(fb) != 3 {
		t.Fatalf("fallback events %v", fb)
	}
	if fb[0]["credential"] != "anthropic.a" || fb[0]["until"] != "2026-12-09T13:00:00Z" ||
		!strings.HasPrefix(fb[0]["reason"].(string), "quota:") {
		t.Fatalf("fallback[0] %v", fb[0])
	}
	if fb[1]["until"] != "2026-12-09T12:00:30Z" || !strings.HasPrefix(fb[1]["reason"].(string), "transient:") {
		t.Fatalf("fallback[1] %v", fb[1])
	}
	if !strings.HasPrefix(fb[2]["reason"].(string), "window:") || fb[2]["until"] != "2026-12-09T13:04:31Z" {
		t.Fatalf("fallback[2] %v", fb[2])
	}
}
