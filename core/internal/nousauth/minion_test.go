package nousauth

// Tests for the minion side of the Nous subscription (v1.1.0 card N1e, R190): the overlord holds and refreshes the
// sign-in; minions get each new access token (never the refresh token), adopt only a newer one, never call the
// portal, and stop with "waiting for the overlord" once their token is past expiry with no newer one.
// The transport here is a goroutine per minion calling WaitNewer on the overlord vault, the same primitive the fleet
// channel's long-held request uses.

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/vault"
)

// minion is one fake minion: its own vault, the pushes it received (as the JSON that crossed the wire).
type minion struct {
	v    *vault.Vault
	dir  string
	mu   sync.Mutex
	wire []string
	got  chan string // access token of each adopted push
}

// follow runs the minion's loop against the overlord vault until ctx ends: hold the request, adopt what comes back.
func (m *minion) follow(ctx context.Context, t *testing.T, ov *vault.Vault, clk *fakeClock) {
	var have time.Time
	for ctx.Err() == nil {
		p, ok := WaitNewer(ctx, ov, have, 500*time.Millisecond)
		if !ok {
			continue
		}
		b, err := json.Marshal(p) // what the overlord puts in the signed reply
		if err != nil {
			t.Error(err)
			return
		}
		m.mu.Lock()
		m.wire = append(m.wire, string(b))
		m.mu.Unlock()
		var in Pushed
		if err := json.Unmarshal(b, &in); err != nil {
			t.Error(err)
			return
		}
		adopted, err := SaveFromOverlord(m.v, "core:nous-push", in, clk.Now())
		if err != nil {
			t.Error(err)
			return
		}
		have = in.ExpiresAt
		if adopted {
			m.got <- in.AccessToken
		}
	}
}

func newMinion(t *testing.T) *minion {
	v, dir := openVault(t)
	return &minion{v: v, dir: dir, got: make(chan string, 8)}
}

func waitGot(t *testing.T, m *minion, want string) {
	t.Helper()
	deadline := time.After(1500 * time.Millisecond)
	for {
		select {
		case got := <-m.got:
			if got == want {
				return
			}
		case <-deadline:
			t.Fatalf("minion did not get %q", want)
		}
	}
}

func TestPushReachesTwoMinionsNeverTheRefreshToken(t *testing.T) {
	clk := newFakeClock()
	p := newRotPortal(t, clk, time.Hour)
	ov, _ := openVault(t)
	signedIn(t, ov, clk, time.Hour)
	rf := newRefresher(p, ov, "")
	ms := []*minion{newMinion(t), newMinion(t)}
	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	for _, m := range ms {
		wg.Add(1)
		go func() { defer wg.Done(); m.follow(ctx, t, ov, clk) }()
	}
	defer func() { cancel(); wg.Wait() }()
	for _, m := range ms { // joining: the current token at once
		waitGot(t, m, access(0))
	}
	clk.Sleep(context.Background(), 59*time.Minute) // due
	if err := rf.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	for i, m := range ms {
		waitGot(t, m, access(1))
		if got := secret(t, m.v, SecretAccess); got != access(1) {
			t.Fatalf("minion %d nous_access = %q", i, got)
		}
		if got := secret(t, m.v, EgressSecret); got != access(1) {
			t.Fatalf("minion %d egress secret = %q", i, got)
		}
		if live(m.v, SecretRefresh) {
			t.Fatalf("minion %d holds a refresh token", i)
		}
		m.mu.Lock()
		for _, w := range m.wire {
			if strings.Contains(w, "refresh") {
				t.Fatalf("pushed payload carries a refresh token: %s", w)
			}
			var keys map[string]any
			_ = json.Unmarshal([]byte(w), &keys)
			if len(keys) != 2 || keys["access_token"] == nil || keys["expires_at"] == nil {
				t.Fatalf("pushed payload keys = %v", keys)
			}
		}
		m.mu.Unlock()
		noClearText(t, m.dir, refresh(0), refresh(1))
	}
	if n := p.calls.Load(); n != 1 {
		t.Fatalf("portal calls = %d, want 1 (the overlord's refresh only; minions never call it)", n)
	}
}

func TestLateMinionGetsCurrentTokenAtOnce(t *testing.T) {
	clk := newFakeClock()
	p := newRotPortal(t, clk, time.Hour)
	ov, _ := openVault(t)
	signedIn(t, ov, clk, time.Hour)
	rf := newRefresher(p, ov, "")
	clk.Sleep(context.Background(), 59*time.Minute)
	if err := rf.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	got, ok := WaitNewer(ctx, ov, time.Time{}, time.Minute)
	if !ok || got.AccessToken != access(1) || time.Since(start) > 150*time.Millisecond {
		t.Fatalf("late join got %v ok=%v after %s", got.AccessToken, ok, time.Since(start))
	}
	m := newMinion(t)
	if adopted, err := SaveFromOverlord(m.v, "core:nous-push", got, clk.Now()); err != nil || !adopted {
		t.Fatalf("adopt: %v %v", adopted, err)
	}
	if st, _ := MinionState(m.v, clk.Now()); st != StateSignedIn {
		t.Fatalf("state = %q", st)
	}
	// A minion that already has it waits for the hold, then hears "nothing newer".
	short, cancel2 := context.WithTimeout(context.Background(), time.Second)
	defer cancel2()
	if _, ok := WaitNewer(short, ov, got.ExpiresAt, 50*time.Millisecond); ok {
		t.Fatal("WaitNewer returned the token the minion already has")
	}
}

func TestExpiredMinionWaitsForTheOverlord(t *testing.T) {
	clk := newFakeClock()
	m := newMinion(t)
	if err := m.v.Put(vault.ScopeNode, EgressSecret, []byte("sk-owner-api-key"), "human:cheng"); err != nil {
		t.Fatal(err)
	}
	first := Pushed{AccessToken: access(0), ExpiresAt: clk.Now().Add(time.Hour)}
	if adopted, err := SaveFromOverlord(m.v, "core:nous-push", first, clk.Now()); err != nil || !adopted {
		t.Fatalf("adopt: %v %v", adopted, err)
	}
	if got := secret(t, m.v, SecretAPIKey); got != "sk-owner-api-key" {
		t.Fatalf("api key kept = %q", got)
	}
	if stopped, err := StopIfExpired(m.v, "core:nous-push", clk.Now()); err != nil || stopped {
		t.Fatalf("stopped a live token: %v %v", stopped, err)
	}
	clk.Sleep(context.Background(), time.Hour+time.Second)
	stopped, err := StopIfExpired(m.v, "core:nous-push", clk.Now())
	if err != nil || !stopped {
		t.Fatalf("expired token not stopped: %v %v", stopped, err)
	}
	st, msg := MinionState(m.v, clk.Now())
	if st != StateWaiting || msg != "waiting for the overlord" {
		t.Fatalf("state = %q %q", st, msg)
	}
	if live(m.v, EgressSecret) || live(m.v, SecretAccess) {
		t.Fatal("the expired token is still there for a model call")
	}
	// Stopping twice is quiet; an expired push is never adopted.
	if again, err := StopIfExpired(m.v, "core:nous-push", clk.Now()); err != nil || again {
		t.Fatalf("second stop: %v %v", again, err)
	}
	if adopted, _ := SaveFromOverlord(m.v, "core:nous-push", first, clk.Now()); adopted {
		t.Fatal("adopted an expired token")
	}
	next := Pushed{AccessToken: access(1), ExpiresAt: clk.Now().Add(time.Hour)}
	if adopted, err := SaveFromOverlord(m.v, "core:nous-push", next, clk.Now()); err != nil || !adopted {
		t.Fatalf("adopt newer: %v %v", adopted, err)
	}
	if got := secret(t, m.v, EgressSecret); got != access(1) {
		t.Fatalf("egress after the overlord came back = %q", got)
	}
	if st, _ := MinionState(m.v, clk.Now()); st != StateSignedIn {
		t.Fatalf("state = %q", st)
	}
}

func TestMinionAdoptsOnlyNewerAndNeverTouchesTheOverlordVault(t *testing.T) {
	clk := newFakeClock()
	m := newMinion(t)
	newer := Pushed{AccessToken: access(2), ExpiresAt: clk.Now().Add(2 * time.Hour)}
	older := Pushed{AccessToken: access(1), ExpiresAt: clk.Now().Add(time.Hour)}
	if adopted, err := SaveFromOverlord(m.v, "core:nous-push", newer, clk.Now()); err != nil || !adopted {
		t.Fatalf("adopt: %v %v", adopted, err)
	}
	if adopted, err := SaveFromOverlord(m.v, "core:nous-push", older, clk.Now()); err != nil || adopted {
		t.Fatalf("adopted an older token: %v %v", adopted, err)
	}
	if got := secret(t, m.v, SecretAccess); got != access(2) {
		t.Fatalf("nous_access = %q", got)
	}
	if _, err := SaveFromOverlord(m.v, "core:nous-push", Pushed{}, clk.Now()); err == nil {
		t.Fatal("empty push accepted")
	}
	// The machine that holds the sign-in (a vault with the refresh token) is kept by its own refresher.
	ov, _ := openVault(t)
	signedIn(t, ov, clk, time.Hour)
	if adopted, err := SaveFromOverlord(ov, "core:nous-push", Pushed{AccessToken: access(9), ExpiresAt: clk.Now().Add(3 * time.Hour)}, clk.Now()); err != nil || adopted {
		t.Fatalf("overwrote the overlord vault: %v %v", adopted, err)
	}
	if stopped, _ := StopIfExpired(ov, "core:nous-push", clk.Now().Add(5*time.Hour)); stopped {
		t.Fatal("stopped the overlord's own token")
	}
	if got := secret(t, ov, SecretAccess); got != access(0) {
		t.Fatalf("overlord nous_access = %q", got)
	}
}

func TestWaitNewerWakesOnSignOutAndSignIn(t *testing.T) {
	clk := newFakeClock()
	ov, _ := openVault(t)
	done := make(chan Pushed, 1)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
		defer cancel()
		p, _ := WaitNewer(ctx, ov, time.Time{}, time.Second)
		done <- p
	}()
	time.Sleep(20 * time.Millisecond)
	signedIn(t, ov, clk, time.Hour) // a sign-in while a minion waits reaches it at once
	select {
	case p := <-done:
		if p.AccessToken != access(0) {
			t.Fatalf("got %q", p.AccessToken)
		}
	case <-time.After(900 * time.Millisecond):
		t.Fatal("a sign-in did not wake the waiting minion")
	}
}
