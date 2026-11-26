package release

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

// stagedProbation returns a manager (with a fake clock) whose slot a is active in probation, plus a second bundle to stage.
func stagedProbation(t *testing.T, root string, clock *fakeClock) (*Manager, func(ver string)) {
	t.Helper()
	tmp := t.TempDir()
	pub, priv := mustKeyPair(t)
	w := openTestLedger(t, tmp)
	mgr, err := NewManager(Config{Root: root, Ledger: w, PinnedKey: pub, PinnedKeyID: "k", Now: clock.Now})
	if err != nil {
		t.Fatal(err)
	}
	stage := func(ver string) {
		b, sig := buildSignedBundle(t, tmp, ver, map[string]string{"package.json": `{"v":"` + ver + `"}`}, "k", priv, clock.Now())
		if err := mgr.Stage(b, sig); err != nil {
			t.Fatalf("Stage %s: %v", ver, err)
		}
	}
	stage("0.1.0")
	if err := mgr.Activate(); err != nil {
		t.Fatal(err)
	}
	return mgr, stage
}

func confirmCfg(clock *fakeClock, probe func() (bool, int)) ConfirmConfig {
	return ConfirmConfig{
		Probe: probe, Poll: time.Millisecond, Grace: time.Minute,
		Sleep: func(ctx context.Context, d time.Duration) error { clock.Advance(2 * time.Minute); return ctx.Err() },
	}
}

func TestConfirmProbationHealthySlotIsPromotedAndNextStageAccepted(t *testing.T) {
	clock := &fakeClock{now: time.Date(2026, 11, 26, 9, 0, 0, 0, time.UTC)}
	mgr, stage := stagedProbation(t, filepath.Join(t.TempDir(), "root"), clock)
	out, err := mgr.ConfirmProbation(context.Background(), confirmCfg(clock, func() (bool, int) { return true, 0 }))
	if err != nil || out != ConfirmPromoted {
		t.Fatalf("out=%q err=%v", out, err)
	}
	st := mgr.Status()
	if st.ProbationUntil != nil || st.LKG != "a" || st.Slots.A.Status != SlotActive {
		t.Fatalf("not confirmed: %+v", st)
	}
	n := 0
	for _, e := range readLedgerEvents(t, mgr.ledger) {
		if e.Kind == EventPromotedLKG {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("promoted events = %d, want 1", n)
	}
	stage("0.2.0") // a second stage is no longer refused by probation
	if err := mgr.Activate(); err != nil {
		t.Fatalf("second Activate: %v", err)
	}
}

func TestConfirmProbationAuxDownAtDeadlineRollsBack(t *testing.T) {
	clock := &fakeClock{now: time.Date(2026, 11, 26, 9, 0, 0, 0, time.UTC)}
	root := filepath.Join(t.TempDir(), "root")
	mgr, stage := stagedProbation(t, root, clock)
	// make a confirmed LKG first so there is something to roll back to
	if out, _ := mgr.ConfirmProbation(context.Background(), confirmCfg(clock, func() (bool, int) { return true, 0 })); out != ConfirmPromoted {
		t.Fatal(out)
	}
	stage("0.2.0")
	if err := mgr.Activate(); err != nil {
		t.Fatal(err)
	}
	out, err := mgr.ConfirmProbation(context.Background(), confirmCfg(clock, func() (bool, int) { return false, 0 }))
	if err != nil || out != ConfirmRolledBack {
		t.Fatalf("out=%q err=%v", out, err)
	}
	st := mgr.Status()
	if st.Current != "a" || st.Slots.B.Status != SlotQuarantined || st.ProbationUntil != nil {
		t.Fatalf("not rolled back: %+v", st)
	}

	// crashloop inside the window
	stage("0.3.0")
	if err := mgr.Activate(); err != nil {
		t.Fatal(err)
	}
	calls := 0
	out, err = mgr.ConfirmProbation(context.Background(), ConfirmConfig{
		Poll: time.Millisecond, Grace: time.Minute,
		Sleep: func(ctx context.Context, d time.Duration) error { return nil },
		Probe: func() (bool, int) { calls++; return true, calls },
	})
	if err != nil || out != ConfirmRolledBack {
		t.Fatalf("crashloop: out=%q err=%v", out, err)
	}
}

func TestConfirmProbationRestartResumesTimerAndDoesNotConfirmEarly(t *testing.T) {
	clock := &fakeClock{now: time.Date(2026, 11, 26, 9, 0, 0, 0, time.UTC)}
	root := filepath.Join(t.TempDir(), "root")
	mgr, _ := stagedProbation(t, root, clock)
	clock.Advance(4 * time.Minute) // 4 of 10 minutes elapsed, then the core restarts
	mgr2, err := NewManager(Config{Root: root, Ledger: mgr.ledger, Now: clock.Now})
	if err != nil {
		t.Fatal(err)
	}
	polls := 0
	ctx, cancel := context.WithCancel(context.Background())
	out, err := mgr2.ConfirmProbation(ctx, ConfirmConfig{
		Poll: time.Millisecond, Grace: time.Minute,
		Probe: func() (bool, int) { return true, 0 },
		Sleep: func(c context.Context, d time.Duration) error {
			polls++
			if polls == 3 { // still inside the window: nothing confirmed yet
				if mgr2.Status().ProbationUntil == nil {
					t.Error("confirmed early")
				}
				cancel()
				return c.Err()
			}
			clock.Advance(time.Minute)
			return nil
		},
	})
	if out != ConfirmNone || err == nil {
		t.Fatalf("out=%q err=%v", out, err)
	}
	if mgr2.Status().ProbationUntil == nil {
		t.Fatal("probation cleared before the original deadline")
	}
	// the rest of the original window elapses -> confirmed
	out, err = mgr2.ConfirmProbation(context.Background(), confirmCfg(clock, func() (bool, int) { return true, 0 }))
	if err != nil || out != ConfirmPromoted {
		t.Fatalf("out=%q err=%v", out, err)
	}
}

// Live defect 26 Nov: a core restarted AFTER deadline+grace (e.g. the owner-keys file was missing at the first start, so
// the check never ran) rolled a healthy slot back because the aux had not reconnected yet. The grace window now starts
// at the core's own start when the deadline is already past.
func TestConfirmProbationLateStartGivesTheAuxItsGraceFromStart(t *testing.T) {
	clock := &fakeClock{now: time.Date(2026, 11, 26, 9, 0, 0, 0, time.UTC)}
	mgr, _ := stagedProbation(t, filepath.Join(t.TempDir(), "root"), clock)
	clock.Advance(30 * time.Minute) // far past deadline + grace
	calls := 0
	out, err := mgr.ConfirmProbation(context.Background(), ConfirmConfig{
		Poll: time.Millisecond, Grace: time.Minute,
		Sleep: func(ctx context.Context, d time.Duration) error { clock.Advance(10 * time.Second); return ctx.Err() },
		Probe: func() (bool, int) { calls++; return calls > 4, 0 }, // the aux reconnects on the 4th poll (~30s in)
	})
	if err != nil || out != ConfirmPromoted {
		t.Fatalf("out=%q err=%v (a late-started core must wait out the grace, not roll back at once)", out, err)
	}
	// an aux that never comes back still rolls back once the grace from the start has run out
	mgr2, stage := stagedProbation(t, filepath.Join(t.TempDir(), "root2"), clock)
	if out, _ := mgr2.ConfirmProbation(context.Background(), confirmCfg(clock, func() (bool, int) { return true, 0 })); out != ConfirmPromoted {
		t.Fatal(out)
	}
	stage("0.2.0")
	if err := mgr2.Activate(); err != nil {
		t.Fatal(err)
	}
	clock.Advance(30 * time.Minute)
	out, err = mgr2.ConfirmProbation(context.Background(), ConfirmConfig{
		Poll: time.Millisecond, Grace: time.Minute,
		Sleep: func(ctx context.Context, d time.Duration) error { clock.Advance(10 * time.Second); return ctx.Err() },
		Probe: func() (bool, int) { return false, 0 },
	})
	if err != nil || out != ConfirmRolledBack {
		t.Fatalf("never-reconnecting aux: out=%q err=%v", out, err)
	}
}
