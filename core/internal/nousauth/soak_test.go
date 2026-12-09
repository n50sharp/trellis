// Accelerated soak test for the Nous subscription token lifecycle (v1.1.0 card N1g, R190).
//
// Runs the overlord Manager + Refresher through 500 rotations with 2 s access tokens, single-use rotating
// refresh tokens, random core restarts between write-back and use, random 5xx and Vercel checkpoint answers,
// and 2 fake minions receiving pushes. Skipped with -short.
package nousauth

import (
	"context"
	"encoding/json"
	"math/rand/v2"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/vault"
)

const (
	soakTargetRefreshes = 500
	soakTokenLife       = 2 * time.Second
	soakOwnerAPIKey     = "sk-nous-owner-fallback-key"
	soakClientID        = "kheira-test"
)

type soakMinion struct {
	v   *vault.Vault
	dir string

	mu          sync.Mutex
	lastIdx     int
	gotFallback bool
	updated     chan struct{}
}

func newSoakMinion(t *testing.T) *soakMinion {
	t.Helper()
	v, dir := openVault(t)
	if err := v.Put(vault.ScopeNode, EgressSecret, []byte(soakOwnerAPIKey), "human:cheng"); err != nil {
		t.Fatal(err)
	}
	return &soakMinion{
		v:       v,
		dir:     dir,
		lastIdx: -1,
		updated: make(chan struct{}, 1),
	}
}

func (m *soakMinion) index() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.lastIdx
}

func (m *soakMinion) fallbackDone() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.gotFallback
}

func (m *soakMinion) signal() {
	select {
	case m.updated <- struct{}{}:
	default:
	}
}

func (m *soakMinion) follow(ctx context.Context, t *testing.T, getOV func() *vault.Vault, clk *fakeClock) {
	var have time.Time
	for ctx.Err() == nil {
		ov := getOV()
		if ov == nil {
			time.Sleep(time.Millisecond)
			continue
		}
		p, ok := WaitNewer(ctx, ov, have, 50*time.Millisecond)
		if !ok {
			continue
		}
		b, err := json.Marshal(p)
		if err != nil {
			t.Errorf("minion marshal push: %v", err)
			return
		}
		if strings.Contains(string(b), "refresh") {
			t.Errorf("pushed payload leaked refresh token: %s", string(b))
			return
		}
		var in Pushed
		if err := json.Unmarshal(b, &in); err != nil {
			t.Errorf("minion unmarshal push: %v", err)
			return
		}
		adopted, err := SaveFromOverlord(m.v, "core:nous-push", in, clk.Now())
		if err != nil {
			t.Errorf("minion SaveFromOverlord: %v", err)
			return
		}
		have = in.ExpiresAt
		if adopted {
			m.mu.Lock()
			if in.ExpiresAt.IsZero() && in.AccessToken == soakOwnerAPIKey {
				m.gotFallback = true
			} else if idx := soakTokenIndex(in.AccessToken); idx >= 0 {
				m.lastIdx = idx
			}
			m.mu.Unlock()
			m.signal()
		}
	}
}

func waitMinionIndex(t *testing.T, m *soakMinion, id, minIdx int) {
	t.Helper()
	if m.index() >= minIdx {
		return
	}
	deadline := time.NewTimer(5 * time.Second)
	defer deadline.Stop()
	for m.index() < minIdx {
		select {
		case <-m.updated:
		case <-deadline.C:
			t.Fatalf("minion %d stuck at token %d, want >= %d", id, m.index(), minIdx)
		}
	}
}

func TestSoak500RefreshesRestartsMinionsAndFallback(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping accelerated Nous soak test in -short mode")
	}

	clk := newFakeClock()
	const seed = uint64(20261209)
	p := newSoakPortal(t, clk, soakTokenLife, seed, 12) // 12% transient 5xx / Vercel checkpoints
	rng := rand.New(rand.NewPCG(seed+1, seed^0x517cc1b727220a95))

	vaultDir := t.TempDir()
	stateDir := t.TempDir()
	claimPath := filepath.Join(stateDir, "nous-refresh.claim")

	ov, err := vault.Open(vaultDir)
	if err != nil {
		t.Fatal(err)
	}
	if err := ov.Put(vault.ScopeNode, EgressSecret, []byte(soakOwnerAPIKey), "human:cheng"); err != nil {
		t.Fatal(err)
	}

	var ovMu sync.Mutex
	curOV := ov
	getOV := func() *vault.Vault {
		ovMu.Lock()
		defer ovMu.Unlock()
		return curOV
	}
	setOV := func(v *vault.Vault) {
		ovMu.Lock()
		curOV = v
		ovMu.Unlock()
	}

	// Start 2 fake minions receiving pushes from the overlord.
	minions := []*soakMinion{newSoakMinion(t), newSoakMinion(t)}
	minionCtx, stopMinions := context.WithCancel(context.Background())
	var minionWG sync.WaitGroup
	for _, m := range minions {
		minionWG.Add(1)
		go func(m *soakMinion) {
			defer minionWG.Done()
			m.follow(minionCtx, t, getOV, clk)
		}(m)
	}
	t.Cleanup(func() {
		stopMinions()
		minionWG.Wait()
	})

	// Initial sign-in through Manager.Start (device-code flow).
	mgr := &Manager{PortalURL: p.URL(), HTTP: p.Client(), Now: clk.Now, Sleep: clk.Sleep}
	if _, err := mgr.Start(context.Background(), soakClientID, ov, "human:cheng"); err != nil {
		t.Fatalf("Manager.Start: %v", err)
	}
	waitState(t, mgr, soakClientID, ov, StateSignedIn)

	// Wait for both minions to receive token 0 on join.
	for i, m := range minions {
		waitMinionIndex(t, m, i, 0)
	}

	var (
		restarts      atomic.Int32
		coreMu        sync.Mutex
		coreCtx       context.Context
		coreCancel    context.CancelFunc
		curRF         *Refresher
		restartReq    = make(chan struct{}, 1)
		doneTarget    = make(chan struct{})
		doneOnce      sync.Once
		allowRestarts atomic.Bool
	)
	allowRestarts.Store(true)

	startCore := func(v *vault.Vault) {
		ctx, cancel := context.WithCancel(context.Background())
		m := &Manager{PortalURL: p.URL(), HTTP: p.Client(), Now: clk.Now, Sleep: clk.Sleep}
		rf := &Refresher{
			Vault:     v,
			ClientID:  func() string { return soakClientID },
			PortalURL: p.URL(),
			HTTP:      p.Client(),
			ClaimPath: claimPath,
			Now:       clk.Now,
			Sleep:     clk.Sleep,
			MinTick:   500 * time.Millisecond,
			MaxTick:   1 * time.Second,
			Skew:      500 * time.Millisecond,
			OnUse: func(acc string) {
				idx := soakTokenIndex(acc)
				if idx < 0 {
					return
				}
				// Minions must always stay within one token of the overlord.
				for i, m := range minions {
					waitMinionIndex(t, m, i, idx-1)
				}
				if idx >= soakTargetRefreshes {
					doneOnce.Do(func() { close(doneTarget) })
				}
			},
		}
		m.SetRefresher(rf)

		coreMu.Lock()
		coreCtx = ctx
		coreCancel = cancel
		curRF = rf
		coreMu.Unlock()
		setOV(v)

		// Watch write-back (SaveTokens -> Changed(v)) to inject random core restarts between write-back and use.
		go func(watchCtx context.Context, watchV *vault.Vault, cancelCore context.CancelFunc) {
			for watchCtx.Err() == nil {
				ch := Changed(watchV)
				select {
				case <-watchCtx.Done():
					return
				case <-ch:
					if allowRestarts.Load() && rng.IntN(100) < 12 {
						// Cancel the core right at write-back (before or around publish/use) and request restart.
						cancelCore()
						select {
						case restartReq <- struct{}{}:
						default:
						}
						return
					}
				}
			}
		}(ctx, v, cancel)

		rf.Start(ctx)
	}

	stopCore := func() *Refresher {
		coreMu.Lock()
		cancel := coreCancel
		rf := curRF
		coreMu.Unlock()
		if cancel != nil {
			cancel()
		}
		if rf != nil {
			deadline := time.Now().Add(5 * time.Second)
			for rf.Running() {
				if time.Now().After(deadline) {
					t.Fatal("timed out waiting for refresher to stop")
				}
				time.Sleep(time.Millisecond)
			}
		}
		return rf
	}

	t.Cleanup(func() { stopCore() })
	startCore(ov)

	// Drive restarts until 500 refreshes complete.
	soakDeadline := time.NewTimer(90 * time.Second)
	defer soakDeadline.Stop()
loop:
	for {
		select {
		case <-doneTarget:
			break loop
		case <-restartReq:
			stopCore()
			newV, err := vault.Open(vaultDir)
			if err != nil {
				t.Fatalf("reopen vault on restart: %v", err)
			}
			restarts.Add(1)
			startCore(newV)
		case <-soakDeadline.C:
			t.Fatalf("soak timed out at %d refreshes (restarts=%d, faults=%d, reused=%d)",
				p.Latest(), restarts.Load(), p.faults.Load(), p.reused.Load())
		}
	}

	allowRestarts.Store(false)
	// Drain any pending restart request so the core stays up for fallback verification.
	select {
	case <-restartReq:
		stopCore()
		newV, err := vault.Open(vaultDir)
		if err != nil {
			t.Fatalf("reopen vault: %v", err)
		}
		startCore(newV)
	default:
	}

	if got := p.Latest(); got < soakTargetRefreshes {
		t.Fatalf("refreshes = %d, want >= %d", got, soakTargetRefreshes)
	}
	if p.reused.Load() != 0 {
		t.Fatalf("refresh token reused %d times", p.reused.Load())
	}
	if p.Revoked() {
		t.Fatal("portal revoked the session")
	}
	if restarts.Load() == 0 {
		t.Fatal("expected at least one core restart during 500 refreshes")
	}
	if p.faults.Load() == 0 || p.checkpoints.Load() == 0 {
		t.Fatalf("expected transient faults and checkpoints (faults=%d, checkpoints=%d)", p.faults.Load(), p.checkpoints.Load())
	}

	// Both minions must catch up to the latest token and never hold a refresh token.
	latest := p.Latest()
	for i, m := range minions {
		waitMinionIndex(t, m, i, latest)
		if live(m.v, SecretRefresh) {
			t.Fatalf("minion %d holds a refresh token", i)
		}
	}

	// Portal stops for good -> refresher ends session -> overlord falls back to the stored API key and pushes it to minions.
	p.StopForGood()

	coreMu.Lock()
	rf := curRF
	_ = coreCtx
	coreMu.Unlock()

	expDeadline := time.NewTimer(10 * time.Second)
	defer expDeadline.Stop()
	for {
		st, _ := rf.State()
		if st == StateExpired && !rf.Running() {
			break
		}
		select {
		case <-expDeadline.C:
			st, msg := rf.State()
			t.Fatalf("timed out waiting for refresher to expire after portal stop (state=%q msg=%q running=%v)", st, msg, rf.Running())
		default:
			time.Sleep(time.Millisecond)
		}
	}

	ovNow := getOV()
	fb := &Fallback{
		Vault:     ovNow,
		Refresher: func() *Refresher { return rf },
	}
	st, err := fb.Check()
	if err != nil {
		t.Fatalf("Fallback.Check: %v", err)
	}
	if st != StateFallback {
		t.Fatalf("Fallback.Check state = %q, want %q", st, StateFallback)
	}
	if got := secret(t, ovNow, EgressSecret); got != soakOwnerAPIKey {
		t.Fatalf("overlord egress secret after fallback = %q, want %q", got, soakOwnerAPIKey)
	}
	if got := secret(t, ovNow, SecretAccess); got != soakOwnerAPIKey {
		t.Fatalf("overlord nous_access after fallback = %q, want %q", got, soakOwnerAPIKey)
	}
	if live(ovNow, SecretRefresh) || live(ovNow, SecretExpiresAt) {
		t.Fatal("overlord still holds refresh token or expiry after fallback")
	}

	// Minions receive the fallback API key push.
	fbDeadline := time.NewTimer(5 * time.Second)
	defer fbDeadline.Stop()
	for i, m := range minions {
		for !m.fallbackDone() {
			select {
			case <-m.updated:
			case <-fbDeadline.C:
				t.Fatalf("minion %d did not receive API key fallback", i)
			}
		}
		if got := secret(t, m.v, EgressSecret); got != soakOwnerAPIKey {
			t.Fatalf("minion %d egress secret after fallback = %q, want %q", i, got, soakOwnerAPIKey)
		}
		if live(m.v, SecretRefresh) {
			t.Fatalf("minion %d holds refresh token after fallback", i)
		}
	}

	t.Logf("soak passed: refreshes=%d restarts=%d faults=%d checkpoints=%d reused=%d",
		p.Latest(), restarts.Load(), p.faults.Load(), p.checkpoints.Load(), p.reused.Load())
}
