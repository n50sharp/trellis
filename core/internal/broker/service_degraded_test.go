package broker

import (
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/policy"
)

func TestDegradedOrphanGate(t *testing.T) {
	for _, effect := range []policy.Effect{policy.Permit, policy.Ask} {
		t.Run(string(effect), func(t *testing.T) {
			e := newEnv(t, effect)
			var orphaned atomic.Bool
			var err error
			e.svc, err = New(Config{
				StateDir: e.svc.cfg.StateDir, NodeID: "n-test", Policy: fakeDecider{effect},
				Recorder: e.rec, Blobs: e.blobs, Runner: e.runner, Resolver: FileResolver{}, Now: e.clk.Now,
				Degraded: func() error {
					if orphaned.Load() {
						return errs.New(errs.E_DEGRADED, "orphan mode")
					}
					return nil
				},
			})
			if err != nil {
				t.Fatal(err)
			}

			// Park an Ask request before entering orphan mode; while orphaned it must not run.
			orphaned.Store(false)
			pre, err := e.svc.Escalate(ctx(), "agent:coder", pkgParams(0))
			if err != nil {
				t.Fatal(err)
			}
			if effect == policy.Permit {
				if pre.State != StateDone || e.runner.count() != 1 {
					t.Fatalf("pre-orphan permit = %+v (runs=%d)", pre, e.runner.count())
				}
			} else if pre.State != StatePending {
				t.Fatalf("pre-orphan ask = %+v", pre)
			}

			orphaned.Store(true)
			runsBefore := e.runner.count()
			if effect == policy.Ask {
				if _, err := e.svc.Decide(ctx(), "human:owner", pre.RequestID, true, "ok"); !isCode(err, errs.E_DEGRADED) {
					t.Fatalf("Decide while orphaned = %v, want E_DEGRADED", err)
				}
				if got, _ := e.svc.Status(ctx(), "agent:coder", pre.RequestID, 0); got.State != StatePending {
					t.Fatalf("already-pending changed while orphaned: %+v", got)
				}
			}

			// New escalation while orphaned is parked pending with reason orphan, even under Permit.
			tk, err := e.svc.Escalate(ctx(), "agent:coder", pkgParams(0))
			if err != nil {
				t.Fatalf("Escalate while orphaned: %v", err)
			}
			if tk.State != StatePending || tk.Reason != "orphan" {
				t.Fatalf("got %+v, want pending reason=orphan", tk)
			}
			if e.runner.count() != runsBefore {
				t.Fatalf("runner ran during orphan mode: %d != %d", e.runner.count(), runsBefore)
			}

			// Clear degraded; pending escalations go on as usual.
			orphaned.Store(false)
			if effect == policy.Permit {
				deadline := time.Now().Add(time.Second)
				for {
					st, err := e.svc.Status(ctx(), "agent:coder", tk.RequestID, 0)
					if err == nil && st.State == StateDone {
						break
					}
					if time.Now().After(deadline) {
						t.Fatalf("orphan-parked permit did not run on recovery: %+v (%v)", st, err)
					}
					time.Sleep(10 * time.Millisecond)
				}
			} else {
				res, err := e.svc.Decide(ctx(), "human:owner", pre.RequestID, true, "ok")
				if err != nil || res.State != StateDone {
					t.Fatalf("Decide after recovery = %+v, %v", res, err)
				}
				res2, err := e.svc.Decide(ctx(), "human:owner", tk.RequestID, true, "ok")
				if err != nil || res2.State != StateDone {
					t.Fatalf("Decide orphan-parked after recovery = %+v, %v", res2, err)
				}
			}
		})
	}
}

func TestNoBundleForbidsEscalate(t *testing.T) {
	e := newEnv(t, policy.Ask)
	var err error
	e.svc, err = New(Config{
		StateDir: e.svc.cfg.StateDir, NodeID: "n-test", Policy: policy.NewNoBundleEngine(),
		Recorder: e.rec, Blobs: e.blobs, Runner: e.runner, Resolver: FileResolver{}, Now: e.clk.Now,
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = e.svc.Escalate(ctx(), "agent:coder", pkgParams(0))
	wantCode(t, err, errs.E_POLICY_FORBID)
}

func isCode(err error, code string) bool {
	var e *errs.Error
	return errors.As(err, &e) && e.Code == code
}
