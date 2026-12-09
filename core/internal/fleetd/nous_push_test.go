package fleetd

// v1.1.0 card N1e (R190): the overlord holds the Nous sign-in and refreshes it; every joined minion gets the current
// access token and its expiry over the cred.renew channel (a held request, answered on the next refresh), writes it
// to its own vault, and never sees the refresh token or calls the portal.

import (
	"encoding/json"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/nousauth"
	"trellis.dev/core/internal/tailnet"
	"trellis.dev/core/internal/vault"
)

const nousPushRefresh = "nous-REFRESH-never-leaves-the-overlord"

// nousVaultOf gives rt its own vault for the Nous secrets (one process runs the overlord and its minions here).
func nousVaultOf(t *testing.T, rt *Runtime) *vault.Vault {
	t.Helper()
	v, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	nousVaults.Store(rt, v)
	t.Cleanup(func() { nousVaults.Delete(rt) })
	return v
}

// noPortal points rt's sign-in manager at a fake portal that counts every call.
func noPortal(t *testing.T, rt *Runtime) *atomic.Int32 {
	t.Helper()
	srv, hits := fakeNousPortal(t)
	nousManagers.Store(rt, &nousauth.Manager{PortalURL: srv.URL, HTTP: srv.Client()})
	t.Cleanup(func() { nousManagers.Delete(rt) })
	return hits
}

func overlordRefresh(t *testing.T, v *vault.Vault, access string, exp time.Time) {
	t.Helper()
	if err := nousauth.SaveTokens(v, "test", nousauth.Token{AccessToken: access, RefreshToken: nousPushRefresh, ExpiresAt: exp}); err != nil {
		t.Fatal(err)
	}
}

func secretOf(v *vault.Vault, name string) string {
	b, err := v.Use(vault.ScopeNode, name, "test", "check", "")
	if err != nil {
		return ""
	}
	return string(b)
}

func waitToken(t *testing.T, v *vault.Vault, access string) {
	t.Helper()
	waitFor(t, "minion vault holds "+access, func() bool {
		return secretOf(v, nousauth.SecretAccess) == access && secretOf(v, nousauth.EgressSecret) == access
	})
}

// watchFanout fails the test if a verified message handed to fleet.subscribe (the aux) carries a Nous token.
func watchFanout(t *testing.T, rt *Runtime, secrets ...string) func() {
	t.Helper()
	ch, cancel := rt.Subscribe(nil)
	done := make(chan struct{})
	var leaked atomic.Value
	go func() {
		defer close(done)
		for d := range ch {
			b, _ := json.Marshal(d)
			for _, s := range secrets {
				if strings.Contains(string(b), s) {
					leaked.Store(d.Envelope.Kind)
				}
			}
		}
	}()
	return func() {
		cancel()
		<-done
		if k := leaked.Load(); k != nil {
			t.Fatalf("a %v message fanned out to fleet.subscribe carries a Nous token", k)
		}
	}
}

func TestNousPushReachesMinionsNeverRefreshToken(t *testing.T) {
	fn := tailnet.NewFakeNet()
	ov := s7Overlord(t, fn, nil)
	vOv := nousVaultOf(t, ov.rt)
	overlordRefresh(t, vOv, "nous-access-1", time.Now().Add(time.Hour))

	a := s7Minion(t, fn, ov, "a")
	b := s7Minion(t, fn, ov, "b")
	va, vb := nousVaultOf(t, a.rt), nousVaultOf(t, b.rt)
	hitsA, hitsB := noPortal(t, a.rt), noPortal(t, b.rt)
	checks := []func(){watchFanout(t, ov.rt, "nous-access-", nousPushRefresh), watchFanout(t, a.rt, "nous-access-", nousPushRefresh),
		watchFanout(t, b.rt, "nous-access-", nousPushRefresh)}

	// Joining: the current token at once.
	waitToken(t, va, "nous-access-1")
	waitToken(t, vb, "nous-access-1")

	// A refresh on the overlord reaches both minions' vaults without them asking the portal.
	overlordRefresh(t, vOv, "nous-access-2", time.Now().Add(2*time.Hour))
	waitToken(t, va, "nous-access-2")
	waitToken(t, vb, "nous-access-2")

	// A minion joining late gets the current token at once.
	c := s7Minion(t, fn, ov, "c")
	vc := nousVaultOf(t, c.rt)
	hitsC := noPortal(t, c.rt)
	waitToken(t, vc, "nous-access-2")

	// What the overlord sends: access token and expiry only, never the refresh token.
	rep, err := a.rt.Link().Request("cred.renew", selfID(a), map[string]string{"nonce": nonce(),
		"ts": time.Now().UTC().Format(time.RFC3339), "nous_have": ""}, 10*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	raw := string(rep.Payload)
	if strings.Contains(raw, nousPushRefresh) || strings.Contains(raw, "refresh") {
		t.Fatalf("pushed payload carries the refresh token: %s", raw)
	}
	var p struct {
		OK   bool                       `json:"ok"`
		Nous map[string]json.RawMessage `json:"nous"`
	}
	if err := json.Unmarshal(rep.Payload, &p); err != nil || !p.OK || len(p.Nous) != 2 || p.Nous["access_token"] == nil || p.Nous["expires_at"] == nil {
		t.Fatalf("reply %s: %v", raw, err)
	}

	for _, v := range []*vault.Vault{va, vb, vc} {
		if secretOf(v, nousauth.SecretRefresh) != "" {
			t.Fatal("a minion vault holds a refresh token")
		}
		if st, _ := nousauth.MinionState(v, time.Now()); st != nousauth.StateSignedIn {
			t.Fatalf("minion state %q", st)
		}
	}
	if n := hitsA.Load() + hitsB.Load() + hitsC.Load(); n != 0 {
		t.Fatalf("minions called the portal %d times", n)
	}
	for _, f := range checks {
		f()
	}
}

func TestNousPushExpiredMinionWaitsForOverlord(t *testing.T) {
	fn := tailnet.NewFakeNet()
	ov := s7Overlord(t, fn, nil)
	vOv := nousVaultOf(t, ov.rt)
	a := s7Minion(t, fn, ov, "a")
	va := nousVaultOf(t, a.rt)
	hits := noPortal(t, a.rt)
	if st, _ := nousauth.MinionState(va, time.Now()); st != nousauth.StateSignedOut {
		t.Fatalf("minion state %q before any sign-in", st)
	}

	// The overlord signs in after the minion joined: the minion's open wait gets it at once. RFC 3339 expiries are
	// whole seconds: 4 s leaves at least 3 s to adopt it before it expires.
	overlordRefresh(t, vOv, "nous-access-short", time.Now().Add(4*time.Second))
	waitToken(t, va, "nous-access-short")

	// Past expiry with no newer token: model calls stop (no token for egress) and the state says so.
	waitFor(t, "minion waiting for the overlord", func() bool {
		st, msg := nousauth.MinionState(va, time.Now())
		return st == nousauth.StateWaiting && msg == "waiting for the overlord" &&
			secretOf(va, nousauth.SecretAccess) == "" && secretOf(va, nousauth.EgressSecret) == ""
	})
	if hits.Load() != 0 {
		t.Fatal("an expired minion called the portal")
	}

	// The overlord's next refresh brings it back.
	overlordRefresh(t, vOv, "nous-access-new", time.Now().Add(time.Hour))
	waitToken(t, va, "nous-access-new")
	if st, _ := nousauth.MinionState(va, time.Now()); st != nousauth.StateSignedIn {
		t.Fatalf("minion state %q after the refresh", st)
	}
	if hits.Load() != 0 {
		t.Fatal("the minion called the portal")
	}
}
