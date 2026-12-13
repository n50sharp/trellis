package broker

import (
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/policy"
)

func realPolicyEnv(t *testing.T, degraded ...func() error) *env {
	t.Helper()
	b, err := policy.LoadBundleFromDir(filepath.Join("..", "..", "..", "policy"))
	if err != nil {
		t.Fatalf("load policy bundle: %v", err)
	}
	eng, err := policy.NewEngine(b)
	if err != nil {
		t.Fatalf("new policy engine: %v", err)
	}
	e := newEnv(t, policy.Ask)
	cfg := Config{
		StateDir: filepath.Join(e.dir, "state"),
		NodeID:   "n-test",
		Policy:   eng,
		Recorder: e.rec,
		Blobs:    e.blobs,
		Runner:   e.runner,
		Resolver: FileResolver{},
		Now:      e.clk.Now,
	}
	if len(degraded) > 0 {
		cfg.Degraded = degraded[0]
	}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	e.svc = s
	return e
}

func appActEscParams(class string, wait int) EscalateParams {
	return EscalateParams{
		Op: OpAppAct,
		Args: rawJSON(AppActArgs{
			PaneID: "pane-1",
			Step:   3,
			Digest: "sha256:" + strings.Repeat("a", 64),
			Class:  class,
			Label:  "Delete order #42",
			Origin: "https://shop.example",
		}),
		Justification: "delete order",
		SessionID:     "s1",
		WaitMS:        intp(wait),
	}
}

func TestAppActApproveConsumeOnceAndDoubleConsumeConflict(t *testing.T) {
	e := realPolicyEnv(t)
	tk, err := e.svc.Escalate(ctx(), "aux", appActEscParams("delete", 0))
	if err != nil || tk.State != StatePending || tk.RequestID == "" {
		t.Fatalf("escalate ask: tk=%+v err=%v", tk, err)
	}
	// Default TTL is 15 min.
	r, _ := e.svc.store.Get(tk.RequestID)
	if got := r.Expires.Sub(r.Created); got != 15*time.Minute {
		t.Fatalf("ttl = %v, want 15m", got)
	}
	// Approve does NOT invoke helper runner.
	dt, err := e.svc.Decide(ctx(), "human:owner", tk.RequestID, true, "ok")
	if err != nil || dt.State != StateApproved {
		t.Fatalf("decide approve: tk=%+v err=%v", dt, err)
	}
	if e.runner.count() != 0 {
		t.Fatalf("runner count = %d, want 0", e.runner.count())
	}

	digest := "sha256:" + strings.Repeat("a", 64)
	ct, err := e.svc.Consume(ctx(), "aux", tk.RequestID, digest)
	if err != nil || ct.State != StateDone {
		t.Fatalf("consume once: tk=%+v err=%v", ct, err)
	}
	// Consume twice -> E_CONFLICT.
	_, err = e.svc.Consume(ctx(), "aux", tk.RequestID, digest)
	wantCode(t, err, errs.E_CONFLICT)
	// Outcome and conflict were ledgered.
	evs, err := e.w.Read(1, 0)
	if err != nil || len(evs) < 6 {
		t.Fatalf("ledger events: len=%d err=%v", len(evs), err)
	}
}

func TestAppActConsumeDigestMismatch(t *testing.T) {
	e := realPolicyEnv(t)
	tk, err := e.svc.Escalate(ctx(), "agent:coder", appActEscParams("pay", 0))
	if err != nil || tk.State != StatePending {
		t.Fatalf("escalate: %+v %v", tk, err)
	}
	if _, err := e.svc.Decide(ctx(), "admin", tk.RequestID, true, ""); err != nil {
		t.Fatal(err)
	}
	// Wrong digest -> E_CONFLICT, request stays approved until valid digest or expiry.
	_, err = e.svc.Consume(ctx(), "aux", tk.RequestID, "sha256:"+strings.Repeat("b", 64))
	wantCode(t, err, errs.E_CONFLICT)
	// Correct digest still works once.
	ct, err := e.svc.Consume(ctx(), "aux", tk.RequestID, "sha256:"+strings.Repeat("a", 64))
	if err != nil || ct.State != StateDone {
		t.Fatalf("consume after mismatch: %+v %v", ct, err)
	}
}

func TestAppActExpiryAndDenyAndPermit(t *testing.T) {
	// 1. Expiry (appActTTL, 15 min).
	e := realPolicyEnv(t)
	tk, err := e.svc.Escalate(ctx(), "aux", appActEscParams("send", 0))
	if err != nil || tk.State != StatePending {
		t.Fatalf("escalate: %+v %v", tk, err)
	}
	e.clk.Add(appActTTL)
	_, err = e.svc.Decide(ctx(), "admin", tk.RequestID, true, "")
	wantCode(t, err, errs.E_EXPIRED)
	_, err = e.svc.Consume(ctx(), "aux", tk.RequestID, "sha256:"+strings.Repeat("a", 64))
	wantCode(t, err, errs.E_EXPIRED)

	// Approved then expired before consume -> E_EXPIRED.
	tk2, err := e.svc.Escalate(ctx(), "aux", appActEscParams("accept_terms", 0))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.Decide(ctx(), "admin", tk2.RequestID, true, ""); err != nil {
		t.Fatal(err)
	}
	e.clk.Add(appActTTL)
	_, err = e.svc.Consume(ctx(), "aux", tk2.RequestID, "sha256:"+strings.Repeat("a", 64))
	wantCode(t, err, errs.E_EXPIRED)

	// 2. Deny -> E_CONFLICT on consume.
	tk3, err := e.svc.Escalate(ctx(), "aux", appActEscParams("delete", 0))
	if err != nil {
		t.Fatal(err)
	}
	dt, err := e.svc.Decide(ctx(), "human:owner", tk3.RequestID, false, "no")
	if err != nil || dt.State != StateDenied {
		t.Fatalf("deny: %+v %v", dt, err)
	}
	_, err = e.svc.Consume(ctx(), "aux", tk3.RequestID, "sha256:"+strings.Repeat("a", 64))
	wantCode(t, err, errs.E_CONFLICT)

	// 3. Permit path (class "none" in default Cedar policy) -> approved at once, no helper execution, consumable once.
	ptk, err := e.svc.Escalate(ctx(), "aux", appActEscParams("none", 0))
	if err != nil || ptk.State != StateApproved {
		t.Fatalf("permit path: %+v %v", ptk, err)
	}
	if e.runner.count() != 0 {
		t.Fatalf("runner count = %d, want 0", e.runner.count())
	}
	ct, err := e.svc.Consume(ctx(), "aux", ptk.RequestID, "sha256:"+strings.Repeat("a", 64))
	if err != nil || ct.State != StateDone {
		t.Fatalf("consume permit: %+v %v", ct, err)
	}
	_, err = e.svc.Consume(ctx(), "aux", ptk.RequestID, "sha256:"+strings.Repeat("a", 64))
	wantCode(t, err, errs.E_CONFLICT)

	// 4. Forbid path -> E_POLICY_FORBID.
	ef := newEnv(t, policy.Forbid)
	_, err = ef.svc.Escalate(ctx(), "aux", appActEscParams("delete", 0))
	wantCode(t, err, errs.E_POLICY_FORBID)
}

func TestAppActValidationAndGuards(t *testing.T) {
	if !OpAppAct.Valid() {
		t.Fatal("app.act must be a valid op")
	}
	e := realPolicyEnv(t)
	badLabel := strings.Repeat("x", MaxAppActLabelChars+1)
	_, err := e.svc.Escalate(ctx(), "aux", EscalateParams{
		Op: OpAppAct,
		Args: rawJSON(AppActArgs{
			PaneID: "p1", Step: 1, Digest: "sha256:aa", Class: "delete", Label: badLabel, Origin: "https://shop.example",
		}),
	})
	wantCode(t, err, errs.E_BAD_REQUEST)

	// admin cannot escalate app.act; non-aux cannot consume; unknown id returns E_NOT_FOUND.
	_, err = e.svc.Escalate(ctx(), "admin", appActEscParams("delete", 0))
	wantCode(t, err, errs.E_FORBIDDEN)
	_, err = e.svc.Consume(ctx(), "agent:coder", "esc-1", "sha256:aa")
	wantCode(t, err, errs.E_FORBIDDEN)
	_, err = e.svc.Consume(ctx(), "aux", "missing-id", "sha256:aa")
	wantCode(t, err, errs.E_NOT_FOUND)

	// Untrusted-only provenance is refused and never parked.
	p := appActEscParams("delete", 0)
	p.Provenance = []Provenance{{ID: "web-1", Trust: "untrusted"}}
	_, err = e.svc.Escalate(ctx(), "aux", p)
	wantCode(t, err, errs.E_FORBIDDEN)

	// aux may escalate app.act only; ttl_s other than 900 (15 min) is refused.
	_, err = e.svc.Escalate(ctx(), "aux", pkgParams(0))
	wantCode(t, err, errs.E_FORBIDDEN)
	p = appActEscParams("delete", 0)
	p.TTLS = 86400
	_, err = e.svc.Escalate(ctx(), "aux", p)
	wantCode(t, err, errs.E_BAD_REQUEST)
	p.TTLS = int(appActTTL / time.Second)
	if tk, err := e.svc.Escalate(ctx(), "aux", p); err != nil || tk.State != StatePending {
		t.Fatalf("ttl_s 900: %+v %v", tk, err)
	}
}

func TestAppActConsumeNeedsArgsDigest(t *testing.T) {
	e := realPolicyEnv(t)
	tk, err := e.svc.Escalate(ctx(), "aux", appActEscParams("pay", 0))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.Decide(ctx(), "admin", tk.RequestID, true, ""); err != nil {
		t.Fatal(err)
	}
	r, _ := e.svc.store.Get(tk.RequestID)
	if r.State != StateApproved || r.Binary != "builtin:app.act" {
		t.Fatalf("decided app.act ran or changed: %+v", r)
	}
	// The broker's own action digest is not the pane digest shown on the approval card.
	_, err = e.svc.Consume(ctx(), "aux", tk.RequestID, r.Digest)
	wantCode(t, err, errs.E_CONFLICT)
}

func TestAppActOrphanResumeApprovesWithoutRunning(t *testing.T) {
	var orphaned atomic.Bool
	orphaned.Store(true)
	e := realPolicyEnv(t, func() error {
		if orphaned.Load() {
			return errs.New(errs.E_DEGRADED, "orphan mode")
		}
		return nil
	})
	tk, err := e.svc.Escalate(ctx(), "aux", appActEscParams("none", 0))
	if err != nil || tk.State != StatePending {
		t.Fatalf("orphaned permit should park: %+v %v", tk, err)
	}
	orphaned.Store(false)
	if _, err := e.svc.ExpireDue(ctx()); err != nil {
		t.Fatal(err)
	}
	if r, _ := e.svc.store.Get(tk.RequestID); r.State != StateApproved || e.runner.count() != 0 {
		t.Fatalf("resume: state=%s runs=%d", r.State, e.runner.count())
	}
	if ct, err := e.svc.Consume(ctx(), "aux", tk.RequestID, "sha256:"+strings.Repeat("a", 64)); err != nil || ct.State != StateDone {
		t.Fatalf("consume resumed: %+v %v", ct, err)
	}
}

func TestAppActModeConfirmParksEvenWhenPolicyPermits(t *testing.T) {
	e := realPolicyEnv(t)
	// class none is permitted by policy: without confirm it is approved at once.
	tk, err := e.svc.Escalate(ctx(), "aux", appActEscParams("none", 0))
	if err != nil || tk.State != StateApproved {
		t.Fatalf("escalate class none: tk=%+v err=%v", tk, err)
	}
	p := appActEscParams("none", 0)
	p.Args = rawJSON(AppActArgs{PaneID: "pane-1", Step: 4, Digest: "sha256:" + strings.Repeat("c", 64), Class: "none", Label: "Next", Origin: "https://shop.example", Confirm: true})
	tk, err = e.svc.Escalate(ctx(), "aux", p)
	if err != nil || tk.State != StatePending || tk.RequestID == "" {
		t.Fatalf("escalate mode confirm: tk=%+v err=%v, want pending for a human", tk, err)
	}
	evs, err := e.w.Read(1, 0)
	if err != nil {
		t.Fatal(err)
	}
	requested := false
	for _, ev := range evs {
		if ev.Kind == "approval_requested" {
			requested = true
		}
	}
	if !requested {
		t.Fatal("mode confirm wrote no approval_requested")
	}
}

// The core keeps an app.act request as long as the machine holds the action for the owner (15 min), so an
// Approve on the overlord page at 14 min is accepted and one at 16 min is refused as expired.
func TestAppActLateDecision(t *testing.T) {
	if appActTTL != 15*time.Minute {
		t.Fatalf("appActTTL = %v, want 15m (the machine's approval hold)", appActTTL)
	}
	e := realPolicyEnv(t)
	late, err := e.svc.Escalate(ctx(), "aux", appActEscParams("send", 0))
	if err != nil || late.State != StatePending {
		t.Fatalf("escalate: %+v %v", late, err)
	}
	e.clk.Add(14 * time.Minute)
	if d, err := e.svc.Decide(ctx(), "admin", late.RequestID, true, ""); err != nil || d.State != StateApproved {
		t.Fatalf("approve at 14 min: %+v %v", d, err)
	}
	if ct, err := e.svc.Consume(ctx(), "aux", late.RequestID, "sha256:"+strings.Repeat("a", 64)); err != nil || ct.State != StateDone {
		t.Fatalf("consume after a 14 min approval: %+v %v", ct, err)
	}

	tooLate, err := e.svc.Escalate(ctx(), "aux", appActEscParams("send", 0))
	if err != nil {
		t.Fatal(err)
	}
	e.clk.Add(16 * time.Minute)
	_, err = e.svc.Decide(ctx(), "admin", tooLate.RequestID, true, "")
	wantCode(t, err, errs.E_EXPIRED)
}
