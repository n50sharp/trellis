package nousauth

// Tests for the overlord's Nous token refresher (v1.1.0 card N1d, R190): refresh ahead of expiry, single-use
// refresh rotation, write-back before use, one refresh at a time (also across two refreshers), invalid_grant ->
// expired, 5xx/checkpoint -> back-off with tokens kept, the egress secret holds the current JWT, nous_api_key kept.
//
// Deterministic: the refresher and the fake portal share a fakeClock (nousauth_test.go) whose Sleep advances
// virtual time at once, so no outcome depends on machine load. Real time appears only as generous timeouts on
// conditions that happen within microseconds, and as the portal's delay that widens a would-be overlap.

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/vault"
)

// rotPortal is a fake Nous portal token endpoint with single-use rotating refresh tokens: every good refresh
// retires the token it was given and issues refresh-<n+1> / access <n+1>. A retired token gets the portal's
// "refresh token reuse" answer, so any double use fails the test. Expiry is on the shared fake clock.
type rotPortal struct {
	t        *testing.T
	clk      *fakeClock
	srv      *httptest.Server
	life     time.Duration // lifetime of issued tokens
	delay    time.Duration // real delay per call (widens any overlap)
	mu       sync.Mutex
	n        int
	current  string
	expiry   map[string]time.Time // refresh token -> expiry of the access token issued with it
	left     []time.Duration      // access-token life left at each good refresh
	calls    atomic.Int32
	inflight atomic.Int32
	maxIn    atomic.Int32
	reused   atomic.Int32
	steps    []func(http.ResponseWriter) bool // optional answers before the normal one; true = handled
	sent     []string                         // refresh tokens received, in order
}

func access(n int) string  { return fmt.Sprintf("eyJhbGciOiJIUzI1NiJ9.access-%d.sig", n) }
func refresh(n int) string { return fmt.Sprintf("refresh-token-%d-0123456789", n) }

func newRotPortal(t *testing.T, clk *fakeClock, life time.Duration) *rotPortal {
	p := &rotPortal{t: t, clk: clk, life: life, current: refresh(0), expiry: map[string]time.Time{refresh(0): clk.Now().Add(life)}}
	p.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		if q.URL.Path != "/api/oauth/token" || q.Method != http.MethodPost {
			http.NotFound(w, q)
			return
		}
		if in := p.inflight.Add(1); in > p.maxIn.Load() {
			p.maxIn.Store(in)
		}
		defer p.inflight.Add(-1)
		time.Sleep(p.delay)
		_ = q.ParseForm()
		if q.PostForm.Get("grant_type") != "refresh_token" || q.PostForm.Get("client_id") != "kheira-test" || q.PostForm.Get("refresh_token") != "" {
			t.Errorf("refresh form = %v", q.PostForm)
		}
		tok := q.Header.Get("x-nous-refresh-token")
		k := p.calls.Add(1) - 1
		p.mu.Lock()
		defer p.mu.Unlock()
		p.sent = append(p.sent, tok)
		if int(k) < len(p.steps) && p.steps[k](w) {
			return
		}
		if tok != p.current {
			p.reused.Add(1)
			jsonReply(400, map[string]string{"error": "invalid_grant", "error_description": "Refresh token reuse detected; session revoked"})(w)
			return
		}
		now := p.clk.Now()
		p.left = append(p.left, p.expiry[tok].Sub(now))
		p.n++
		p.current = refresh(p.n)
		p.expiry[p.current] = now.Add(p.life)
		jsonReply(200, map[string]any{"access_token": access(p.n), "refresh_token": refresh(p.n), "token_type": "Bearer",
			"expires_in": int(p.life / time.Second), "scope": Scope})(w)
	}))
	t.Cleanup(p.srv.Close)
	return p
}

func (p *rotPortal) latest() int { p.mu.Lock(); defer p.mu.Unlock(); return p.n }

// signedIn puts the first token pair in the vault the way the N1b sign-in does, expiring life from the clock.
func signedIn(t *testing.T, v *vault.Vault, clk *fakeClock, life time.Duration) {
	t.Helper()
	if err := SaveTokens(v, "human:cheng", Token{AccessToken: access(0), RefreshToken: refresh(0), ExpiresAt: clk.Now().Add(life)}); err != nil {
		t.Fatal(err)
	}
}

func secret(t *testing.T, v *vault.Vault, name string) string {
	t.Helper()
	b, err := v.Use(vault.ScopeNode, name, "core", "test", "")
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	return string(b)
}

// newRefresher uses the Hermes defaults (120 s skew, 60 s .. 15 min tick) on the portal's fake clock.
func newRefresher(p *rotPortal, v *vault.Vault, claim string) *Refresher {
	return &Refresher{Vault: v, ClientID: func() string { return "kheira-test" }, PortalURL: p.srv.URL, HTTP: p.srv.Client(),
		ClaimPath: claim, Now: p.clk.Now, Sleep: p.clk.Sleep}
}

// startLoop starts r and stops it after n uses of a new access token (OnUse); at cleanup it stops the loop and
// waits for it to end (before the temp dirs go). The returned channel closes when the loop has ended.
func startLoop(t *testing.T, r *Refresher, n int) <-chan struct{} {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	uses := 0
	prev := r.OnUse
	r.OnUse = func(acc string) {
		if prev != nil {
			prev(acc)
		}
		if uses++; uses >= n {
			cancel()
		}
	}
	r.Start(ctx)
	ended := make(chan struct{})
	go func() {
		<-ctx.Done()
		for r.Running() {
			time.Sleep(time.Millisecond)
		}
		close(ended)
	}()
	t.Cleanup(func() {
		cancel()
		<-ended
	})
	return ended
}

// within fails unless ch closes within a generous real-time timeout (the condition itself is immediate).
func within(t *testing.T, what string, ch <-chan struct{}) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(20 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
	}
}

// Refresh happens before expiry: tokens live 1 h; with the Hermes timing (tick = lifetime/4 = 15 min, skew 120 s)
// each refresh token is redeemed when 17 min or less of its access token is left, and never after expiry.
func TestRefresherRefreshesBeforeExpiry(t *testing.T) {
	clk := newFakeClock()
	p := newRotPortal(t, clk, time.Hour)
	v, _ := openVault(t)
	signedIn(t, v, clk, time.Hour)
	r := newRefresher(p, v, filepath.Join(t.TempDir(), "nous-refresh.claim"))
	within(t, "three refreshes", startLoop(t, r, 3))
	if p.latest() != 3 || p.reused.Load() != 0 {
		t.Fatalf("refreshes %d, reused %d", p.latest(), p.reused.Load())
	}
	horizon := DefaultMaxTick + DefaultSkew
	for i, left := range p.left {
		if left <= 0 || left > horizon {
			t.Fatalf("refresh %d with %s of the access token left, want (0, %s]", i, left, horizon)
		}
	}
	if st, msg := r.State(); st == StateExpired {
		t.Fatalf("state expired: %s", msg)
	}
	if got := secret(t, v, EgressSecret); got != access(3) {
		t.Fatalf("egress secret = %q, want the current JWT %q", got, access(3))
	}
	// Short-lived tokens (8 min): the tick drops to a quarter of the lifetime (2 min), floored at 60 s.
	clk2 := newFakeClock()
	p2 := newRotPortal(t, clk2, 8*time.Minute)
	v2, _ := openVault(t)
	signedIn(t, v2, clk2, 8*time.Minute)
	within(t, "two short-lived refreshes", startLoop(t, newRefresher(p2, v2, ""), 2))
	if p2.latest() != 2 {
		t.Fatalf("short-lived refreshes %d", p2.latest())
	}
	for i, left := range p2.left {
		if left <= 0 || left > 2*time.Minute+DefaultSkew {
			t.Fatalf("short-lived refresh %d with %s left", i, left)
		}
	}
}

// Write-back before use: when the new access token is handed on (the egress secret), the vault already holds the new
// refresh and access tokens. The egress secret nous then holds the current JWT, and the owner's API key is copied
// once to nous_api_key and never overwritten.
func TestRefresherWritesBackBeforeUse(t *testing.T) {
	for _, egress := range []string{EgressSecret, LegacyEgressSecret} {
		t.Run(egress, func(t *testing.T) {
			clk := newFakeClock()
			p := newRotPortal(t, clk, time.Hour)
			v, dir := openVault(t)
			if err := v.Put(vault.ScopeNode, egress, []byte("sk-owner-api-key"), "human:cheng"); err != nil {
				t.Fatal(err)
			}
			signedIn(t, v, clk, time.Hour)
			r := newRefresher(p, v, filepath.Join(t.TempDir(), "claim"))
			r.Skew = 2 * time.Hour // always due
			var uses []string
			r.OnUse = func(acc string) {
				uses = append(uses, acc)
				n := p.latest()
				if acc != access(n) {
					t.Errorf("used %q, want %q", acc, access(n))
				}
				if got := secret(t, v, SecretRefresh); got != refresh(n) {
					t.Errorf("at use the vault refresh token is %q, want the new %q", got, refresh(n))
				}
				if got := secret(t, v, SecretAccess); got != access(n) {
					t.Errorf("at use the vault access token is %q, want %q", got, access(n))
				}
			}
			for i := 1; i <= 2; i++ {
				if err := r.Refresh(context.Background()); err != nil {
					t.Fatalf("refresh %d: %v", i, err)
				}
				if got := secret(t, v, egress); got != access(i) {
					t.Fatalf("egress secret %s = %q after refresh %d, want the current JWT", egress, got, i)
				}
				if got := secret(t, v, SecretAPIKey); got != "sk-owner-api-key" {
					t.Fatalf("nous_api_key = %q after refresh %d", got, i)
				}
			}
			if len(uses) != 2 || p.reused.Load() != 0 {
				t.Fatalf("uses %d, reused %d", len(uses), p.reused.Load())
			}
			if egress == LegacyEgressSecret && live(v, EgressSecret) {
				t.Fatal("made a second egress secret next to the legacy one")
			}
			if exp := secret(t, v, SecretExpiresAt); exp != clk.Now().Add(time.Hour).Format(time.RFC3339) {
				t.Fatalf("expiry stored = %q", exp)
			}
			noClearText(t, dir, access(1), access(2), refresh(1), refresh(2), "sk-owner-api-key")
		})
	}
}

func TestRefresherNeverOverwritesAPIKey(t *testing.T) {
	clk := newFakeClock()
	p := newRotPortal(t, clk, time.Hour)
	v, _ := openVault(t)
	if err := v.Put(vault.ScopeNode, SecretAPIKey, []byte("sk-original"), "human:cheng"); err != nil {
		t.Fatal(err)
	}
	if err := v.Put(vault.ScopeNode, EgressSecret, []byte("sk-other-key"), "human:cheng"); err != nil {
		t.Fatal(err)
	}
	signedIn(t, v, clk, time.Hour)
	r := newRefresher(p, v, "")
	r.Skew = 2 * time.Hour
	for range 2 {
		if err := r.Refresh(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if got := secret(t, v, SecretAPIKey); got != "sk-original" {
		t.Fatalf("nous_api_key overwritten: %q", got)
	}
	if got := secret(t, v, EgressSecret); got != access(2) {
		t.Fatalf("egress = %q", got)
	}
	// Without any egress key there is nothing to copy: no nous_api_key appears, and the JWT is never copied there.
	clk2 := newFakeClock()
	p2 := newRotPortal(t, clk2, time.Hour)
	v2, _ := openVault(t)
	signedIn(t, v2, clk2, time.Hour)
	r2 := newRefresher(p2, v2, "")
	r2.Skew = 2 * time.Hour
	for range 2 {
		if err := r2.Refresh(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if live(v2, SecretAPIKey) {
		t.Fatalf("a JWT was copied into nous_api_key: %q", secret(t, v2, SecretAPIKey))
	}
	if got := secret(t, v2, EgressSecret); got != access(2) {
		t.Fatalf("egress = %q", got)
	}
}

// Two refreshes never run at once: one refresher (mutex) and two refreshers sharing a claim file (two cores).
// The portal rotates tokens, so an overlap would also show as a reused refresh token.
func TestRefresherOneAtATime(t *testing.T) {
	clk := newFakeClock()
	p := newRotPortal(t, clk, time.Hour)
	p.delay = 20 * time.Millisecond
	v, _ := openVault(t)
	signedIn(t, v, clk, time.Hour)
	claim := filepath.Join(t.TempDir(), "nous-refresh.claim")
	a, b := newRefresher(p, v, claim), newRefresher(p, v, claim)
	a.Skew, b.Skew = 2*time.Hour, 2*time.Hour
	var wg sync.WaitGroup
	var fails atomic.Int32
	for i := range 10 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r := a
			if i%2 == 1 {
				r = b
			}
			if err := r.Refresh(context.Background()); err != nil {
				fails.Add(1)
				t.Errorf("refresh: %v", err)
			}
		}()
	}
	wg.Wait()
	if m := p.maxIn.Load(); m != 1 {
		t.Fatalf("%d refreshes ran at once", m)
	}
	if n := p.reused.Load(); n != 0 || fails.Load() != 0 || p.calls.Load() != 10 {
		t.Fatalf("reused %d, failed %d, calls %d", n, fails.Load(), p.calls.Load())
	}
	if got := secret(t, v, SecretRefresh); got != refresh(p.latest()) {
		t.Fatalf("vault refresh %q, portal current %q", got, refresh(p.latest()))
	}
	if _, err := os.Stat(claim); !os.IsNotExist(err) {
		t.Fatalf("claim file left behind: %v", err)
	}

	// A claim held by another core: the refresher waits (the hook proves it found the claim taken) and makes no
	// portal call until the claim is released.
	if err := os.WriteFile(claim, []byte("other core"), 0o600); err != nil {
		t.Fatal(err)
	}
	waiting := make(chan struct{})
	var once sync.Once
	a.onClaimWait = func() { once.Do(func() { close(waiting) }) }
	before := p.calls.Load()
	done := make(chan error, 1)
	go func() { done <- a.Refresh(context.Background()) }()
	within(t, "the refresher to wait for the claim", waiting)
	if p.calls.Load() != before {
		t.Fatal("refreshed while another core held the claim")
	}
	if err := os.Remove(claim); err != nil {
		t.Fatal(err)
	}
	finished := make(chan struct{})
	var err error
	go func() { err = <-done; close(finished) }()
	within(t, "the refresh after the claim was released", finished)
	if err != nil {
		t.Fatal(err)
	}
	if p.calls.Load() != before+1 {
		t.Fatalf("calls %d, want %d", p.calls.Load(), before+1)
	}
}

// A refresher that waited for the claim re-reads the vault: if the other one already refreshed, it does not
// refresh again (and never with the old token).
func TestRefresherSkipsWhenAnotherJustRefreshed(t *testing.T) {
	clk := newFakeClock()
	p := newRotPortal(t, clk, time.Hour)
	v, _ := openVault(t)
	signedIn(t, v, clk, 2*time.Minute) // due: 2 min left < 60 s tick + 120 s skew
	claim := filepath.Join(t.TempDir(), "claim")
	a, b := newRefresher(p, v, claim), newRefresher(p, v, claim)
	if err := a.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := b.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	if n := p.calls.Load(); n != 1 {
		t.Fatalf("portal called %d times; the second refresher should have seen the fresh token", n)
	}
}

// invalid_grant / refresh token reuse -> expired, the dead refresh token is revoked, no further refresh.
func TestRefresherInvalidGrantExpires(t *testing.T) {
	answers := map[string]func(http.ResponseWriter) bool{
		"invalid_grant": func(w http.ResponseWriter) bool {
			jsonReply(400, map[string]string{"error": "invalid_grant"})(w)
			return true
		},
		"reused": func(w http.ResponseWriter) bool {
			jsonReply(400, map[string]string{"error": "refresh_token_reused"})(w)
			return true
		},
		"reuse_description": func(w http.ResponseWriter) bool {
			jsonReply(400, map[string]string{"error": "invalid_request", "error_description": "refresh token reuse detected"})(w)
			return true
		},
		"401_no_code": func(w http.ResponseWriter) bool {
			jsonReply(401, map[string]string{"message": "nope"})(w)
			return true
		},
	}
	for name, ans := range answers {
		t.Run(name, func(t *testing.T) {
			clk := newFakeClock()
			p := newRotPortal(t, clk, time.Hour)
			p.steps = []func(http.ResponseWriter) bool{ans, ans, ans}
			v, _ := openVault(t)
			signedIn(t, v, clk, time.Hour)
			r := newRefresher(p, v, filepath.Join(t.TempDir(), "claim"))
			r.Skew = 2 * time.Hour
			err := r.Refresh(context.Background())
			if !errors.Is(err, ErrSessionEnded) {
				t.Fatalf("err = %v", err)
			}
			st, msg := r.State()
			if st != StateExpired || !strings.Contains(msg, "sign in again") {
				t.Fatalf("state = %s %q", st, msg)
			}
			if live(v, SecretRefresh) {
				t.Fatal("the dead refresh token is still stored")
			}
			m := &Manager{}
			m.SetRefresher(r)
			if s := m.Status("kheira-test", v); s.State != StateExpired || s.Message == "" {
				t.Fatalf("owner status = %+v", s)
			}
			if err := r.Refresh(context.Background()); !errors.Is(err, ErrSessionEnded) {
				t.Fatalf("second refresh err = %v", err)
			}
			// Start decides synchronously: an ended session starts no loop.
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			r.Start(ctx)
			if r.Running() {
				t.Fatal("the loop started after the session ended")
			}
			if n := p.calls.Load(); n != 1 {
				t.Fatalf("portal called %d times after the session ended", n)
			}
		})
	}
}

// 5xx and the edge checkpoint: back off (growing, honouring Retry-After), keep the tokens, then succeed with the
// same refresh token.
func TestRefresherBacksOffAndKeepsTokens(t *testing.T) {
	clk := newFakeClock()
	p := newRotPortal(t, clk, time.Hour)
	html503 := func(w http.ResponseWriter) bool {
		w.Header().Set("Content-Type", "text/html")
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte("<html>down</html>"))
		return true
	}
	json502 := func(w http.ResponseWriter) bool {
		jsonReply(502, map[string]string{"error": "bad_gateway"})(w)
		return true
	}
	cp := func(w http.ResponseWriter) bool { checkpoint(http.StatusForbidden)(w); return true }
	p.steps = []func(http.ResponseWriter) bool{html503, json502, html503, cp}
	v, _ := openVault(t)
	if err := v.Put(vault.ScopeNode, EgressSecret, []byte("sk-owner-api-key"), "human:cheng"); err != nil {
		t.Fatal(err)
	}
	signedIn(t, v, clk, time.Hour)
	r := newRefresher(p, v, filepath.Join(t.TempDir(), "claim"))
	r.Skew = 2 * time.Hour // always due: every sleep below is a back-off

	// One attempt: a retryable error, tokens untouched, not expired.
	err := r.Refresh(context.Background())
	if err == nil || errors.Is(err, ErrSessionEnded) {
		t.Fatalf("err = %v", err)
	}
	if got := secret(t, v, SecretRefresh); got != refresh(0) {
		t.Fatalf("refresh token changed on 5xx: %q", got)
	}
	if got := secret(t, v, SecretAccess); got != access(0) {
		t.Fatalf("access token changed on 5xx: %q", got)
	}
	if st, _ := r.State(); st == StateExpired {
		t.Fatal("expired on 5xx")
	}

	// The loop backs off through the 502, the 503 and the checkpoint, then refreshes with the same (kept) token.
	within(t, "a refresh after the outage", startLoop(t, r, 1))
	clk.mu.Lock()
	sleeps := append([]time.Duration(nil), clk.sleeps...)
	clk.mu.Unlock()
	// Doubling back-off after the 502 and the 503, then the checkpoint's Retry-After (2 s, floored at 5 s).
	want := []time.Duration{10 * time.Second, 20 * time.Second, 5 * time.Second}
	if fmt.Sprint(sleeps) != fmt.Sprint(want) {
		t.Fatalf("back-offs = %v, want %v", sleeps, want)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.sent) != 5 {
		t.Fatalf("portal calls = %d (%v)", len(p.sent), p.sent)
	}
	for i, tok := range p.sent {
		if tok != refresh(0) {
			t.Fatalf("call %d sent %q, want the kept token", i, tok)
		}
	}
	if got := secret(t, v, SecretRefresh); got != refresh(1) || p.reused.Load() != 0 {
		t.Fatalf("after outage refresh = %q, reused %d", got, p.reused.Load())
	}
}

// Started only when signed in: no tokens -> no loop, no portal call. A later sign-in starts it.
func TestRefresherIdleWhenSignedOut(t *testing.T) {
	clk := newFakeClock()
	p := newRotPortal(t, clk, time.Hour)
	v, _ := openVault(t)
	r := newRefresher(p, v, "")
	ended := startLoop(t, r, 1)
	if r.Running() || p.calls.Load() != 0 { // Start decides synchronously
		t.Fatalf("running %v, calls %d", r.Running(), p.calls.Load())
	}
	signedIn(t, v, clk, time.Hour)
	r.SignedIn() // what Manager.run calls after saving a new sign-in
	within(t, "a refresh after sign-in and the loop to stop", ended)
	if p.latest() != 1 || len(p.left) != 1 || p.left[0] <= 0 || p.left[0] > DefaultMaxTick+DefaultSkew {
		t.Fatalf("refreshes %d, left %v", p.latest(), p.left)
	}
}
