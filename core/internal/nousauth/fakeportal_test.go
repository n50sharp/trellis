// Fake Nous portal for the accelerated soak test (v1.1.0 card N1g, R190).
//
// Issues 2 s access tokens and single-use rotating refresh tokens, revokes the session on any refresh-token reuse
// (matching the real portal), injects random 5xx and Vercel checkpoint answers, and can stop for good to trigger
// the API-key fallback.
package nousauth

import (
	"fmt"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// soakPortal is a fake Nous OAuth portal for soak testing.
type soakPortal struct {
	t    *testing.T
	clk  *fakeClock
	srv  *httptest.Server
	life time.Duration

	mu          sync.Mutex
	rng         *rand.Rand
	faultPct    int // percentage (0..100) of refresh calls that return a transient 5xx or checkpoint
	consecFault int
	maxConsec   int
	n           int
	current     string
	issued      bool
	revoked     bool
	stopped     bool
	expiry      map[string]time.Time
	left        []time.Duration

	calls       atomic.Int32
	reused      atomic.Int32
	faults      atomic.Int32
	checkpoints atomic.Int32
}

func soakAccess(n int) string  { return fmt.Sprintf("eyJhbGciOiJIUzI1NiJ9.soak-access-%d.sig", n) }
func soakRefresh(n int) string { return fmt.Sprintf("soak-refresh-%d-0123456789abcdef", n) }

func newSoakPortal(t *testing.T, clk *fakeClock, life time.Duration, seed uint64, faultPct int) *soakPortal {
	p := &soakPortal{
		t:         t,
		clk:       clk,
		life:      life,
		rng:       rand.New(rand.NewPCG(seed, seed^0x9e3779b97f4a7c15)),
		faultPct:  faultPct,
		maxConsec: 3,
		expiry:    make(map[string]time.Time),
	}
	p.srv = httptest.NewServer(http.HandlerFunc(p.handle))
	t.Cleanup(p.srv.Close)
	return p
}

func (p *soakPortal) URL() string          { return p.srv.URL }
func (p *soakPortal) Client() *http.Client { return p.srv.Client() }

func (p *soakPortal) Latest() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.n
}

func (p *soakPortal) Revoked() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.revoked
}

// StopForGood makes all subsequent refresh requests fail permanently (invalid_grant) so the refresher ends the
// session and the overlord falls back to the stored API key.
func (p *soakPortal) StopForGood() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.stopped = true
}

func (p *soakPortal) handle(w http.ResponseWriter, q *http.Request) {
	if q.Method != http.MethodPost {
		http.NotFound(w, q)
		return
	}
	switch q.URL.Path {
	case "/api/oauth/device/code":
		p.handleDeviceCode(w)
	case "/api/oauth/token":
		p.handleToken(w, q)
	default:
		http.NotFound(w, q)
	}
}

func (p *soakPortal) handleDeviceCode(w http.ResponseWriter) {
	jsonReply(http.StatusOK, map[string]any{
		"device_code":      "dev-soak-code",
		"user_code":        "SOAK-1234",
		"verification_uri": p.srv.URL + "/verify",
		"expires_in":       300,
		"interval":         1,
	})(w)
}

func (p *soakPortal) handleToken(w http.ResponseWriter, q *http.Request) {
	_ = q.ParseForm()
	switch q.PostForm.Get("grant_type") {
	case DeviceCodeGrantType:
		p.mu.Lock()
		defer p.mu.Unlock()
		if !p.issued {
			now := p.clk.Now()
			p.n = 0
			p.current = soakRefresh(0)
			p.expiry[p.current] = now.Add(p.life)
			p.issued = true
		}
		jsonReply(http.StatusOK, map[string]any{
			"access_token":  soakAccess(0),
			"refresh_token": soakRefresh(0),
			"token_type":    "Bearer",
			"expires_in":    int(p.life / time.Second),
			"scope":         Scope,
		})(w)
	case RefreshGrantType:
		p.handleRefresh(w, q)
	default:
		jsonReply(http.StatusBadRequest, map[string]string{"error": "unsupported_grant_type"})(w)
	}
}

func (p *soakPortal) handleRefresh(w http.ResponseWriter, q *http.Request) {
	if q.PostForm.Get("client_id") != "kheira-test" || q.PostForm.Get("refresh_token") != "" {
		p.t.Errorf("unexpected refresh form: %v", q.PostForm)
	}
	tok := q.Header.Get("X-Nous-Refresh-Token")
	p.calls.Add(1)

	p.mu.Lock()
	defer p.mu.Unlock()

	if p.revoked {
		jsonReply(http.StatusBadRequest, map[string]string{
			"error":             "invalid_grant",
			"error_description": "Session revoked after refresh token reuse",
		})(w)
		return
	}

	if tok == "" || tok != p.current {
		p.reused.Add(1)
		p.revoked = true
		jsonReply(http.StatusBadRequest, map[string]string{
			"error":             "invalid_grant",
			"error_description": "Refresh token reuse detected; session revoked",
		})(w)
		return
	}

	if p.stopped {
		jsonReply(http.StatusUnauthorized, map[string]string{
			"error":             "invalid_grant",
			"error_description": "Nous portal stopped for good",
		})(w)
		return
	}

	if p.faultPct > 0 && p.consecFault < p.maxConsec && p.rng.IntN(100) < p.faultPct {
		p.consecFault++
		p.faults.Add(1)
		if p.rng.IntN(2) == 0 {
			// Vercel checkpoint (403 or 429 with X-Vercel-Mitigated).
			p.checkpoints.Add(1)
			code := http.StatusForbidden
			if p.rng.IntN(2) == 0 {
				code = http.StatusTooManyRequests
			}
			w.Header().Set("X-Vercel-Mitigated", "deny")
			w.Header().Set("Retry-After", "1")
			w.Header().Set("Content-Type", "text/html")
			w.WriteHeader(code)
			_, _ = w.Write([]byte("<html>Vercel Security Checkpoint</html>"))
			return
		}
		// Transient 5xx.
		statuses := []int{http.StatusInternalServerError, http.StatusBadGateway, http.StatusServiceUnavailable}
		w.WriteHeader(statuses[p.rng.IntN(len(statuses))])
		_, _ = w.Write([]byte("upstream error"))
		return
	}

	p.consecFault = 0
	now := p.clk.Now()
	p.left = append(p.left, p.expiry[tok].Sub(now))
	p.n++
	p.current = soakRefresh(p.n)
	p.expiry[p.current] = now.Add(p.life)
	jsonReply(http.StatusOK, map[string]any{
		"access_token":  soakAccess(p.n),
		"refresh_token": p.current,
		"token_type":    "Bearer",
		"expires_in":    int(p.life / time.Second),
		"scope":         Scope,
	})(w)
}

// soakTokenIndex extracts the integer generation from soakAccess(n) ("...soak-access-<n>.sig"), or -1 if not a soak JWT.
func soakTokenIndex(tok string) int {
	const prefix = ".soak-access-"
	i := strings.Index(tok, prefix)
	if i < 0 {
		return -1
	}
	rest := tok[i+len(prefix):]
	j := strings.IndexByte(rest, '.')
	if j < 0 {
		return -1
	}
	n, err := strconv.Atoi(rest[:j])
	if err != nil {
		return -1
	}
	return n
}
