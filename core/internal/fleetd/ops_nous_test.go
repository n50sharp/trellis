package fleetd

// v1.1.0 card N1f (R190): fleet.status carries the Nous lines (minion "waiting for the overlord", the API key
// fallback, the plan limit) as degraded entries, read from a cache the background watch fills.

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/nousauth"
	"trellis.dev/core/internal/tailnet"
	"trellis.dev/core/internal/vault"
)

const opsNousKey = "sk-nous-owner-key-ops"

// fastNousStatus makes the background Nous watch pass every few milliseconds for this test.
func fastNousStatus(t *testing.T) {
	t.Helper()
	old := nousStatusEvery
	nousStatusEvery = 20 * time.Millisecond
	t.Cleanup(func() { nousStatusEvery = old })
}

func statusOf(t *testing.T, rt *Runtime) Status {
	t.Helper()
	st, err := rt.Status(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return st
}

// nousOf is the cached report behind the lines (what fleet.status shows comes from it).
func nousOf(t *testing.T, rt *Runtime) *nousauth.Report {
	t.Helper()
	return rt.nousWatch().report()
}

func hasDegraded(st Status, what, detail string) bool {
	for _, d := range st.Degraded {
		if d.What == what && d.Detail == detail {
			return true
		}
	}
	return false
}

func noTokenInStatus(t *testing.T, st Status, secrets ...string) {
	t.Helper()
	b, _ := json.Marshal(st)
	for _, s := range secrets {
		if strings.Contains(string(b), s) {
			t.Fatalf("fleet.status carries a Nous token: %s", b)
		}
	}
}

func TestMinionStatusShowsWaitingForOverlord(t *testing.T) {
	fastNousStatus(t)
	fn := tailnet.NewFakeNet()
	ov := s7Overlord(t, fn, nil)
	nousVaultOf(t, ov.rt) // the overlord holds no token: nothing newer comes
	a := s7Minion(t, fn, ov, "a")
	va := nousVaultOf(t, a.rt)

	// Nothing Nous on this minion yet: no nous object, no degraded line.
	if st := statusOf(t, a.rt); nousOf(t, a.rt) != nil || hasDegraded(st, "nous", nousauth.WaitingMessage) {
		t.Fatalf("status before any token: %+v", nousOf(t, a.rt))
	}
	if _, err := nousauth.SaveFromOverlord(va, "fleet:overlord", nousauth.Pushed{AccessToken: "nous-access-ops-short",
		ExpiresAt: time.Now().Add(2 * time.Second)}, time.Now()); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "minion status signed in", func() bool {
		n := nousOf(t, a.rt)
		return n != nil && n.State == nousauth.StateSignedIn
	})
	// Past expiry with no newer token from the overlord: the status page says so (not only a log line).
	waitFor(t, "minion status waiting for the overlord", func() bool {
		st, n := statusOf(t, a.rt), nousOf(t, a.rt)
		return n != nil && n.State == nousauth.StateWaiting && n.Message == nousauth.WaitingMessage &&
			hasDegraded(st, "nous", nousauth.WaitingMessage)
	})
	noTokenInStatus(t, statusOf(t, a.rt), "nous-access-ops-short")
}

func TestOverlordSwitchToAPIKeyReachesMinionsAndStatus(t *testing.T) {
	fastNousStatus(t)
	fn := tailnet.NewFakeNet()
	ov := s7Overlord(t, fn, nil)
	vOv := nousVaultOf(t, ov.rt)
	if err := vOv.Put(vault.ScopeNode, nousauth.EgressSecret, []byte(opsNousKey), "test"); err != nil {
		t.Fatal(err)
	}
	overlordRefresh(t, vOv, "nous-access-ops-1", time.Now().Add(time.Hour))
	a := s7Minion(t, fn, ov, "a")
	va := nousVaultOf(t, a.rt)
	noPortal(t, a.rt)
	waitToken(t, va, "nous-access-ops-1")

	// As N1d leaves it: the subscription token in egress, the owner's key kept as nous_api_key.
	if err := vOv.Rotate(vault.ScopeNode, nousauth.EgressSecret, []byte("nous-access-ops-1"), "test"); err != nil {
		t.Fatal(err)
	}
	if err := vOv.Put(vault.ScopeNode, nousauth.SecretAPIKey, []byte(opsNousKey), "test"); err != nil {
		t.Fatal(err)
	}
	if st := statusOf(t, ov.rt); hasDegraded(st, "nous", nousauth.FallbackMessage) {
		t.Fatal("fallback line while the subscription is in use")
	}

	// The owner picks the API key in core.toml [nous] auth.
	cfg := filepath.Join(t.TempDir(), "core.toml")
	if err := os.WriteFile(cfg, []byte("[nous]\nauth = \"api_key\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	ov.rt.canvas().ConfigPath = cfg

	waitFor(t, "overlord on the API key", func() bool {
		st, n := statusOf(t, ov.rt), nousOf(t, ov.rt)
		return secretOf(vOv, nousauth.EgressSecret) == opsNousKey && n != nil &&
			n.State == nousauth.StateFallback && n.Mode == nousauth.ModeAPIKey &&
			hasDegraded(st, "nous", nousauth.FallbackMessage)
	})
	// The N1e push carries the key to the minion's own vault secret; its status says fallback.
	waitToken(t, va, opsNousKey)
	waitFor(t, "minion status on the API key", func() bool {
		st, n := statusOf(t, a.rt), nousOf(t, a.rt)
		return n != nil && n.State == nousauth.StateFallback && hasDegraded(st, "nous", nousauth.FallbackMessage)
	})
	noTokenInStatus(t, statusOf(t, ov.rt), opsNousKey, "nous-access-ops-1", nousPushRefresh)
	noTokenInStatus(t, statusOf(t, a.rt), opsNousKey, "nous-access-ops-1", nousPushRefresh)
}

func TestOverlordStatusShowsPlanLimitFromPool(t *testing.T) {
	fastNousStatus(t)
	fn := tailnet.NewFakeNet()
	ov := s7Overlord(t, fn, nil)
	vOv := nousVaultOf(t, ov.rt)
	overlordRefresh(t, vOv, "nous-access-ops-plan", time.Now().Add(time.Hour))

	now := time.Now().UTC().Truncate(time.Second)
	reset := now.Add(5 * time.Hour)
	pool := &budget.Pool{Ledger: ov.led, Now: func() time.Time { return now }}
	body := []byte(`{"error":{"message":"usage_window_and_credits_exhausted","resets_at":"` + reset.Format(time.RFC3339) + `"}}`)
	c, ok, err := pool.Limited(context.Background(), "", "main", nousauth.PlanProvider, nousauth.EgressSecret,
		[]string{nousauth.EgressSecret}, budget.Failure{Status: 402, Body: body})
	if err != nil || !ok || c.Kind != budget.KindPlanWindow {
		t.Fatalf("pool: %+v %v %v", c, ok, err)
	}
	line := nousauth.PlanLimitLine(c.Until)
	waitFor(t, "plan-limit line on the overlord status", func() bool {
		st, n := statusOf(t, ov.rt), nousOf(t, ov.rt)
		return n != nil && n.PlanLimit == line && n.ResetsAt == c.Until.UTC().Format(time.RFC3339) &&
			n.State == nousauth.StateSignedIn && hasDegraded(st, "nous_plan", line)
	})
	// A plan limit is not a dead login: no fallback, the subscription token stays in use.
	if secretOf(vOv, nousauth.SecretAccess) != "nous-access-ops-plan" {
		t.Fatal("a plan limit moved the overlord off the subscription")
	}
	noTokenInStatus(t, statusOf(t, ov.rt), "nous-access-ops-plan", nousPushRefresh)
}
