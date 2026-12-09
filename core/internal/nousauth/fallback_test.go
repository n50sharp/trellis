package nousauth

// v1.1.0 card N1f (R190): the API key fallback, the owner's switch, and the plain status lines.

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/vault"
)

const (
	fbKey     = "sk-nous-owner-key-fallback"
	fbAccess  = "nous-sub-access-fallback"
	fbRefresh = "nous-sub-refresh-fallback"
)

func fbSecret(v *vault.Vault, name string) string {
	b, err := v.Use(vault.ScopeNode, name, "test", "check", "")
	if err != nil {
		return ""
	}
	return string(b)
}

// fbSignedIn is an overlord signed in with the subscription; with a key, the owner's API key was in the egress
// secret before the sign-in (N1d kept it as nous_api_key).
func fbSignedIn(t *testing.T, withKey bool) *vault.Vault {
	t.Helper()
	v, _ := openVault(t)
	if withKey {
		if err := v.Put(vault.ScopeNode, EgressSecret, []byte(fbKey), "test"); err != nil {
			t.Fatal(err)
		}
	}
	if err := SaveTokens(v, "test", Token{AccessToken: fbAccess, RefreshToken: fbRefresh, ExpiresAt: time.Now().Add(time.Hour)}); err != nil {
		t.Fatal(err)
	}
	if err := publishEgress(v, EgressSecret, fbAccess, "test"); err != nil {
		t.Fatal(err)
	}
	if withKey && fbSecret(v, SecretAPIKey) != fbKey {
		t.Fatal("setup: the owner's key was not kept as nous_api_key")
	}
	return v
}

// fbPortal counts every call; a fallback must never reach the portal.
func fbPortal(t *testing.T) (*httptest.Server, *atomic.Int32) {
	t.Helper()
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(srv.Close)
	return srv, &hits
}

func fbNoToken(t *testing.T, r *Report) {
	t.Helper()
	b, _ := json.Marshal(r)
	for _, s := range []string{fbKey, fbAccess, fbRefresh} {
		if strings.Contains(string(b), s) {
			t.Fatalf("the status carries a token value: %s", b)
		}
	}
}

func closed(ch <-chan struct{}) bool {
	select {
	case <-ch:
		return true
	default:
		return false
	}
}

func TestFallbackExpiredLoginUsesStoredKeyOnOverlordAndMinions(t *testing.T) {
	v := fbSignedIn(t, true)
	srv, hits := fbPortal(t)
	rf := &Refresher{Vault: v, PortalURL: srv.URL, HTTP: srv.Client()}

	// A minion that already holds the subscription token.
	mv, _ := openVault(t)
	if ok, err := SaveFromOverlord(mv, "fleet:overlord", Pushed{AccessToken: fbAccess, ExpiresAt: time.Now().Add(time.Hour)}, time.Now()); err != nil || !ok {
		t.Fatalf("setup: minion did not adopt the token: %v %v", ok, err)
	}

	// Healthy subscription: nothing to do.
	fb := &Fallback{Vault: v, Refresher: func() *Refresher { return rf }, Mode: func() string { return ModeSubscription }}
	if st, err := fb.Check(); err != nil || st != "" {
		t.Fatalf("healthy subscription: %q %v", st, err)
	}
	if fbSecret(v, EgressSecret) != fbAccess {
		t.Fatal("a healthy subscription lost its egress token")
	}

	// The login dies (N1d state): the overlord goes onto the key at once.
	_ = rf.end("the Nous portal refused the saved sign-in (invalid_grant)")
	pushed := Changed(v)
	st, err := fb.Check()
	if err != nil || st != StateFallback {
		t.Fatalf("expired login with a key: %q %v", st, err)
	}
	if got := fbSecret(v, EgressSecret); got != fbKey {
		t.Fatalf("overlord egress secret %q, want the API key", got)
	}
	if got := fbSecret(v, SecretAccess); got != fbKey {
		t.Fatalf("overlord nous_access %q, want the API key (the push carries it)", got)
	}
	if live(v, SecretRefresh) || live(v, SecretExpiresAt) {
		t.Fatal("the dead sign-in's refresh token or expiry is still live")
	}
	if !closed(pushed) {
		t.Fatal("minions were not woken to receive the key")
	}

	// The N1e push hands the key to the minion unchanged.
	p, ok := Current(v)
	if !ok || p.AccessToken != fbKey || !p.ExpiresAt.IsZero() {
		t.Fatalf("overlord push %v %v, want the key with no expiry", ok, p.ExpiresAt)
	}
	if ok, err := SaveFromOverlord(mv, "fleet:overlord", p, time.Now()); err != nil || !ok {
		t.Fatalf("minion did not adopt the key: %v %v", ok, err)
	}
	if got := fbSecret(mv, EgressSecret); got != fbKey {
		t.Fatalf("minion egress secret %q, want the API key", got)
	}

	// The lines say fallback, lead with the sign-in, and carry no token.
	rep := OverlordReport(v, ModeSubscription, StateExpired)
	if rep == nil || rep.State != StateFallback || !strings.Contains(rep.Message, FallbackMessage) ||
		!strings.HasPrefix(rep.Message, SignInAgainMessage) {
		t.Fatalf("overlord report %+v", rep)
	}
	fbNoToken(t, rep)
	mrep := MinionReport(mv, time.Now())
	if mrep == nil || mrep.State != StateFallback || mrep.Message != FallbackMessage {
		t.Fatalf("minion report %+v", mrep)
	}
	fbNoToken(t, mrep)

	// Idempotent, and the portal was never called.
	if st, err := fb.Check(); err != nil || st != "" {
		t.Fatalf("second pass: %q %v", st, err)
	}
	if hits.Load() != 0 {
		t.Fatalf("the fallback called the portal %d times", hits.Load())
	}
}

func TestFallbackNoKeyStopsAgentsWithThePlainLine(t *testing.T) {
	v := fbSignedIn(t, false)
	rf := &Refresher{Vault: v}
	_ = rf.end("the Nous portal refused the saved sign-in (invalid_grant)")
	fb := &Fallback{Vault: v, Refresher: func() *Refresher { return rf }, Mode: func() string { return ModeSubscription }}

	st, err := fb.Check()
	if err != nil || st != StateStopped {
		t.Fatalf("expired login without a key: %q %v", st, err)
	}
	// Egress has nothing to send (no silent 401 loop) and nothing is pushed.
	if live(v, EgressSecret) || live(v, SecretAccess) || live(v, SecretRefresh) {
		t.Fatal("a dead token is still live for egress")
	}
	if _, ok := Current(v); ok {
		t.Fatal("the overlord still pushes a token")
	}
	rep := OverlordReport(v, ModeSubscription, StateExpired)
	if rep == nil || rep.State != StateStopped || !strings.Contains(rep.Message, "agents are stopped") ||
		!strings.HasPrefix(rep.Message, SignInAgainMessage) {
		t.Fatalf("report %+v", rep)
	}
	fbNoToken(t, rep)
	if st, err := fb.Check(); err != nil || st != "" {
		t.Fatalf("second pass: %q %v", st, err)
	}

	// The owner adds an API key later: the next pass uses it.
	if err := v.Put(vault.ScopeNode, EgressSecret, []byte(fbKey), "human:owner"); err != nil {
		t.Fatal(err)
	}
	if st, err := fb.Check(); err != nil || st != StateFallback {
		t.Fatalf("after a key was added: %q %v", st, err)
	}
	if fbSecret(v, SecretAccess) != fbKey || fbSecret(v, SecretAPIKey) != fbKey {
		t.Fatal("the added key is not used")
	}
}

func TestSwitchToAPIKeyStopsRefreshing(t *testing.T) {
	v := fbSignedIn(t, true)
	srv, hits := fbPortal(t)
	rf := &Refresher{Vault: v, PortalURL: srv.URL, HTTP: srv.Client()}
	fb := &Fallback{Vault: v, Refresher: func() *Refresher { return rf }, Mode: func() string { return ModeAPIKey }}

	if st, err := fb.Check(); err != nil || st != StateFallback {
		t.Fatalf("owner picked the API key: %q %v", st, err)
	}
	if fbSecret(v, EgressSecret) != fbKey || live(v, SecretRefresh) {
		t.Fatal("the key is not in use or the refresh token is still live")
	}
	if st, msg := rf.State(); st != StateExpired || msg != KeyChosenMessage {
		t.Fatalf("refresher state %q %q", st, msg)
	}
	// Refreshing has stopped: a refresh never reaches the portal.
	if err := rf.Refresh(context.Background()); !errors.Is(err, ErrSessionEnded) {
		t.Fatalf("refresh after the switch: %v", err)
	}
	if hits.Load() != 0 {
		t.Fatalf("the portal was called %d times after the switch", hits.Load())
	}
	rep := OverlordReport(v, ModeAPIKey, StateExpired)
	if rep == nil || rep.State != StateFallback || rep.Message != FallbackMessage || rep.Mode != ModeAPIKey {
		t.Fatalf("report %+v", rep)
	}

	// Switching back needs a new sign-in; with the subscription picked again it stays on it.
	if err := SaveTokens(v, "test", Token{AccessToken: "nous-sub-access-2", RefreshToken: "nous-sub-refresh-2", ExpiresAt: time.Now().Add(time.Hour)}); err != nil {
		t.Fatal(err)
	}
	rf.SignedIn()
	fb.Mode = func() string { return ModeSubscription }
	if st, err := fb.Check(); err != nil || st != "" {
		t.Fatalf("after a new sign-in: %q %v", st, err)
	}
	if rep := OverlordReport(v, ModeSubscription, ""); rep == nil || rep.State != StateSignedIn {
		t.Fatalf("after a new sign-in: %+v", rep)
	}
}

func TestModeFromConfig(t *testing.T) {
	dir := t.TempDir()
	for body, want := range map[string]string{
		"":                                     ModeSubscription,
		"[nous]\nclient_id = \"x\"\n":          ModeSubscription,
		"[nous]\nauth = \"api_key\" # owner\n": ModeAPIKey,
		"[nous]\nauth = 'subscription'\n":      ModeSubscription,
		"[other]\nauth = \"api_key\"\n":        ModeSubscription,
	} {
		p := filepath.Join(dir, "core.toml")
		if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if got := ModeFromConfig(p); got != want {
			t.Fatalf("%q: %q, want %q", body, got, want)
		}
	}
	if got := ModeFromConfig(filepath.Join(dir, "missing.toml")); got != ModeSubscription {
		t.Fatalf("missing file: %q", got)
	}
}

func TestPlanLimitLineShowsTheResetTimeFromThePool(t *testing.T) {
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-local")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	now := time.Now().UTC().Truncate(time.Second)
	reset := now.Add(3 * time.Hour)
	pool := &budget.Pool{Ledger: w, Now: func() time.Time { return now }}
	ctx := context.Background()
	names := []string{EgressSecret}

	// Another provider's plan window and a plain rate-limit window on Nous are not a Nous plan limit.
	body := []byte(`{"error":{"message":"usage_window_and_credits_exhausted: your plan limit is reached","resets_at":"` + reset.Format(time.RFC3339) + `"}}`)
	if _, _, err := pool.Limited(ctx, "", "main", "other", "provider.other", []string{"provider.other"}, budget.Failure{Status: 402, Body: body}); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.RateLimited(ctx, "", "main", PlanProvider, EgressSecret, names, time.Minute, "provider answered 429"); err != nil {
		t.Fatal(err)
	}
	pw := &PlanWatch{Ledger: w}
	if err := pw.Scan(ctx, now); err != nil {
		t.Fatal(err)
	}
	if _, ok := pw.Active(now); ok {
		t.Fatal("a plan limit without a Nous plan window")
	}

	// The Nous plan window (K3 kind plan_window): the line names the pool's reset time.
	c, ok, err := pool.Limited(ctx, "", "main", PlanProvider, EgressSecret, names, budget.Failure{Status: 402, Body: body})
	if err != nil || !ok || c.Kind != budget.KindPlanWindow {
		t.Fatalf("pool: %+v %v %v", c, ok, err)
	}
	if err := pw.Scan(ctx, now); err != nil {
		t.Fatal(err)
	}
	until, ok := pw.Active(now)
	if !ok || !until.Equal(c.Until) {
		t.Fatalf("plan limit %v %v, want %v", until, ok, c.Until)
	}
	want := "Nous plan limit reached; resets at " + c.Until.UTC().Format("2006-01-02 15:04") + " UTC"
	if got := PlanLimitLine(until); got != want {
		t.Fatalf("line %q, want %q", got, want)
	}
	rep := (&Report{State: StateSignedIn}).WithPlan(until)
	if rep.PlanLimit != want || rep.ResetsAt != c.Until.UTC().Format(time.RFC3339) {
		t.Fatalf("report %+v", rep)
	}
	if rep := (*Report)(nil).WithPlan(until); rep == nil || rep.State != StatePlanLimit || rep.PlanLimit != want {
		t.Fatalf("report without a sign-in %+v", rep)
	}

	// After the reset the line goes away; a fresh watch finds it again from the ledger (core restart).
	if _, ok := pw.Active(reset.Add(time.Second)); ok {
		t.Fatal("the plan limit outlived its reset")
	}
	fresh := &PlanWatch{Ledger: w}
	if err := fresh.Scan(ctx, now); err != nil {
		t.Fatal(err)
	}
	if got, ok := fresh.Active(now); !ok || !got.Equal(c.Until) {
		t.Fatalf("after a restart %v %v", got, ok)
	}
}
