package broker

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
)

type fakeDecider struct{ effect policy.Effect }

func (f fakeDecider) Decide(policy.Request) policy.Decision {
	d := policy.Decision{Effect: f.effect, Reasons: []string{}, PolicyIDs: []string{"p1"}, BundleVersion: "v1"}
	if f.effect == policy.Forbid {
		d.Reasons = []string{"packages are forbidden here"}
	}
	return d
}

type fakeRunner struct {
	mu   sync.Mutex
	runs []Action
	err  error
	exit int
}

func (f *fakeRunner) Run(_ context.Context, g Grant, a Action) (Transcript, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.runs = append(f.runs, a)
	now := time.Now()
	return Transcript{OSUser: "root", PID: 4242, Exe: "/usr/libexec/trellisd-helper", ExitCode: f.exit,
		Stdout: []byte("ok " + g.GrantID), Stderr: []byte{}, Started: now, Finished: now}, f.err
}

func (f *fakeRunner) count() int { f.mu.Lock(); defer f.mu.Unlock(); return len(f.runs) }

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) Now() time.Time      { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) Add(d time.Duration) { c.mu.Lock(); c.t = c.t.Add(d); c.mu.Unlock() }
func newClock() *clock               { return &clock{t: time.Now()} }
func intp(v int) *int                { return &v }
func rawJSON(v any) json.RawMessage  { b, _ := json.Marshal(v); return b }
func ctx() context.Context           { return context.Background() }
func pkgParams(wait int) EscalateParams {
	return escParams(OpPkgInstall, PkgInstallArgs{Name: "jq"}, wait)
}
func escParams(op Op, args any, wait int) EscalateParams {
	return EscalateParams{Op: op, Args: rawJSON(args), Justification: "need it", SessionID: "s1", WaitMS: intp(wait)}
}

type env struct {
	dir    string
	w      *ledger.Writer
	rec    *audit.Recorder
	blobs  *blob.Store
	runner *fakeRunner
	clk    *clock
	svc    *Service
}

func newEnv(t *testing.T, effect policy.Effect) *env {
	t.Helper()
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { w.Close() })
	rec, err := audit.NewRecorder(w, audit.WithPermitSampleN(1))
	if err != nil {
		t.Fatal(err)
	}
	bs, err := blob.New(filepath.Join(dir, "blobs"))
	if err != nil {
		t.Fatal(err)
	}
	e := &env{dir: dir, w: w, rec: rec, blobs: bs, runner: &fakeRunner{}, clk: newClock()}
	e.svc = e.open(t, effect)
	return e
}

// open (re)creates the service on the same state dir: a core restart.
func (e *env) open(t *testing.T, effect policy.Effect) *Service {
	t.Helper()
	s, err := New(Config{StateDir: filepath.Join(e.dir, "state"), NodeID: "n-test", Policy: fakeDecider{effect},
		Recorder: e.rec, Blobs: e.blobs, Runner: e.runner, Resolver: FileResolver{}, Now: e.clk.Now})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

type rec struct {
	Kind  string
	State string
}

// records returns (kind, state-or-decision) for every ledger event after seq from, and checks each carries
// actor, agent, session and the digest.
func (e *env) records(t *testing.T, digest string) []rec {
	t.Helper()
	evs, err := e.w.Read(1, 0)
	if err != nil {
		t.Fatal(err)
	}
	var out []rec
	for _, ev := range evs {
		var p struct {
			State    string `json:"state"`
			Decision string `json:"decision"`
			Digest   string `json:"digest"`
			Audit    audit.Audit
		}
		if err := json.Unmarshal(ev.Payload, &p); err != nil {
			t.Fatal(err)
		}
		if p.Audit.Actor == "" || ev.AgentID != "coder" || ev.SessionID != "s1" {
			t.Fatalf("%s: missing actor/agent/session: %+v %s %s", ev.Kind, p.Audit, ev.AgentID, ev.SessionID)
		}
		if p.Audit.ActionDigest != digest || (p.Digest != "" && p.Digest != digest) {
			t.Fatalf("%s: digest %s / %s, want %s", ev.Kind, p.Audit.ActionDigest, p.Digest, digest)
		}
		out = append(out, rec{ev.Kind, p.State + p.Decision})
	}
	return out
}

func wantCode(t *testing.T, err error, code string) {
	t.Helper()
	var e *errs.Error
	if !errors.As(err, &e) || e.Code != code {
		t.Fatalf("want %s, got %v", code, err)
	}
}

func TestApproveFlowRecordsAndReplay(t *testing.T) {
	e := newEnv(t, policy.Ask)
	path := abs(t, "motd")
	tk, err := e.svc.Escalate(ctx(), "agent:coder", escParams(OpFSWriteOutside, FSWriteArgs{Path: path, Content: "hi"}, 0))
	if err != nil || tk.State != StatePending || tk.RequestID == "" {
		t.Fatalf("escalate: %+v %v", tk, err)
	}
	// The approval view lists it with the digest, risk and the justification marked untrusted.
	vs, _ := e.svc.List(ctx(), StatePending)
	if len(vs) != 1 || vs[0].Digest != tk.Digest || vs[0].Risk != "medium" || vs[0].JustificationMarked != `<<untrusted "need it">>` {
		t.Fatalf("list: %+v", vs)
	}
	// An agent can neither decide nor see others' requests.
	if _, err := e.svc.Decide(ctx(), "agent:coder", tk.RequestID, true, ""); err == nil {
		t.Fatal("agent decided")
	}
	if _, err := e.svc.Status(ctx(), "agent:other", tk.RequestID, 0); err == nil {
		t.Fatal("other agent saw request")
	}

	// The agent waits in the same turn; the owner approves meanwhile.
	done := make(chan Ticket)
	go func() {
		w, _ := e.svc.Status(ctx(), "agent:coder", tk.RequestID, 5*time.Second)
		done <- w
	}()
	time.Sleep(20 * time.Millisecond)
	dt, err := e.svc.Decide(ctx(), "admin", tk.RequestID, true, "")
	if err != nil || dt.State != StateDone || dt.Result == nil || dt.Result.TranscriptRef == "" || dt.GrantID == "" {
		t.Fatalf("decide: %+v %v", dt, err)
	}
	if w := <-done; w.State != StateDone {
		t.Fatalf("waiter got %+v", w)
	}
	if e.runner.count() != 1 || e.runner.runs[0].Op != OpFSWriteOutside {
		t.Fatalf("runs: %+v", e.runner.runs)
	}
	if _, err := e.svc.Decide(ctx(), "admin", tk.RequestID, true, ""); codeOf(err) != errs.E_CONFLICT {
		t.Fatalf("second decision: %v", err)
	}
	got := e.records(t, tk.Digest)
	want := []rec{{"policy_decision", "ask"}, {"escalation", "pending"}, {"approval_requested", ""},
		{"approval_decided", ""}, {"escalation", "approved"}, {"grant_used", ""}, {"escalation", "done"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("records\n got %v\nwant %v", got, want)
	}
	evs, _ := e.w.Read(1, 0)
	gu, a, err := audit.Decode[audit.GrantUsed](evs[5])
	if err != nil || gu.OSUser != "root" || gu.PID != 4242 || gu.Exe == "" || gu.GrantID != dt.GrantID || a.GrantID != dt.GrantID || gu.TranscriptRef == "" {
		t.Fatalf("grant_used: %+v %+v %v", gu, a, err)
	}
	h, _ := blob.ParseHash(gu.TranscriptRef)
	if !e.blobs.Has(h) {
		t.Fatal("transcript blob missing")
	}

	// Replay of the used grant (also after a restart) is refused and nothing runs.
	g, _ := e.svc.Signer.Sign(Grant{GrantID: dt.GrantID, RequestID: tk.RequestID, ActionDigest: tk.Digest, NodeID: "n-test",
		Expires: e.clk.Now().Add(time.Minute).UTC().Format(time.RFC3339Nano), SingleUse: true, Approver: "admin"})
	s2 := e.open(t, policy.Ask)
	if _, err := s2.ApplyGrant(ctx(), g); codeOf(err) != errs.E_CONFLICT {
		t.Fatalf("replay after restart: %v", err)
	}
	if e.runner.count() != 1 {
		t.Fatal("replay ran")
	}
}

func TestApplyGrantRefusals(t *testing.T) {
	e := newEnv(t, policy.Ask)
	tk, err := e.svc.Escalate(ctx(), "agent:coder", pkgParams(0))
	if err != nil {
		t.Fatal(err)
	}
	mk := func(digest string, ttl time.Duration) Grant {
		g, _ := e.svc.Signer.Sign(Grant{GrantID: "g-" + digest[len(digest)-4:] + ttl.String(), RequestID: tk.RequestID,
			ActionDigest: digest, NodeID: "n-test", Expires: e.clk.Now().Add(ttl).UTC().Format(time.RFC3339Nano),
			SingleUse: true, Approver: "human:owner"})
		return g
	}
	// A grant for a changed argument (other digest) does not match the parked action.
	other, _ := Digest(OpPkgInstall, "builtin:pkg.install", "", PkgInstallArgs{Name: "jq2"}, "")
	_, err = e.svc.ApplyGrant(ctx(), mk(other, time.Minute))
	wantCode(t, err, errs.E_FORBIDDEN)
	// Altered after signing.
	g := mk(tk.Digest, time.Minute)
	g.ActionDigest = other
	_, err = e.svc.ApplyGrant(ctx(), g)
	wantCode(t, err, errs.E_BAD_SIGNATURE)
	// Presented after its expiry.
	g = mk(tk.Digest, time.Second)
	e.clk.Add(2 * time.Second)
	_, err = e.svc.ApplyGrant(ctx(), g)
	wantCode(t, err, errs.E_EXPIRED)
	if e.runner.count() != 0 {
		t.Fatal("refused grant ran")
	}
	if r, _ := e.svc.store.Get(tk.RequestID); r.State != StatePending {
		t.Fatalf("state %s after refusals", r.State)
	}
	// A valid grant from a trusted approver key runs it once.
	out, err := e.svc.ApplyGrant(ctx(), mk(tk.Digest, time.Minute))
	if err != nil || out.State != StateDone || e.runner.count() != 1 {
		t.Fatalf("valid grant: %+v %v", out, err)
	}
}

func TestDenyExpireAndRestart(t *testing.T) {
	e := newEnv(t, policy.Ask)
	tk, _ := e.svc.Escalate(ctx(), "agent:coder", pkgParams(0))
	dt, err := e.svc.Decide(ctx(), "admin", tk.RequestID, false, "not on this box")
	if err != nil || dt.State != StateDenied || dt.Reason != "not on this box" {
		t.Fatalf("deny: %+v %v", dt, err)
	}
	st, _ := e.svc.Status(ctx(), "agent:coder", tk.RequestID, 0)
	if st.State != StateDenied || st.Reason != "not on this box" {
		t.Fatalf("agent sees %+v", st)
	}
	want := []rec{{"policy_decision", "ask"}, {"escalation", "pending"}, {"approval_requested", ""},
		{"approval_decided", ""}, {"escalation", "denied"}}
	if got := e.records(t, tk.Digest); !reflect.DeepEqual(got, want) {
		t.Fatalf("deny records\n got %v\nwant %v", got, want)
	}

	e2 := newEnv(t, policy.Ask)
	p := pkgParams(0)
	p.TTLS = 60
	tk, _ = e2.svc.Escalate(ctx(), "agent:coder", p)
	// Restart while parked: still pending afterwards.
	s2 := e2.open(t, policy.Ask)
	if v, err := s2.Show(ctx(), tk.RequestID); err != nil || v.State != StatePending {
		t.Fatalf("after restart: %+v %v", v, err)
	}
	e2.clk.Add(61 * time.Second)
	ex, err := s2.ExpireDue(ctx())
	if err != nil || len(ex) != 1 {
		t.Fatalf("expire: %v %v", ex, err)
	}
	if _, err := s2.Decide(ctx(), "admin", tk.RequestID, true, ""); codeOf(err) != errs.E_CONFLICT {
		t.Fatalf("approve after expiry: %v", err)
	}
	want = []rec{{"policy_decision", "ask"}, {"escalation", "pending"}, {"approval_requested", ""},
		{"approval_expired", ""}, {"escalation", "expired"}}
	if got := e2.records(t, tk.Digest); !reflect.DeepEqual(got, want) {
		t.Fatalf("expire records\n got %v\nwant %v", got, want)
	}
	if e2.runner.count() != 0 {
		t.Fatal("expired request ran")
	}

	// Restart, then approve a still-parked request.
	e3 := newEnv(t, policy.Ask)
	tk, _ = e3.svc.Escalate(ctx(), "agent:coder", pkgParams(0))
	s3 := e3.open(t, policy.Ask)
	if dt, err := s3.Decide(ctx(), "admin", tk.RequestID, true, ""); err != nil || dt.State != StateDone {
		t.Fatalf("approve after restart: %+v %v", dt, err)
	}
}

func TestForbidPermitExecRawAndUntrusted(t *testing.T) {
	e := newEnv(t, policy.Forbid)
	_, err := e.svc.Escalate(ctx(), "agent:coder", pkgParams(0))
	wantCode(t, err, errs.E_POLICY_FORBID)
	var ee *errs.Error
	if errors.As(err, &ee); ee.Message != "broker: packages are forbidden here" {
		t.Fatalf("reason: %q", ee.Message)
	}
	d, _ := Digest(OpPkgInstall, "builtin:pkg.install", "", PkgInstallArgs{Name: "jq"}, "")
	want := []rec{{"policy_decision", "forbid"}, {"escalation", "denied"}}
	if got := e.records(t, d); !reflect.DeepEqual(got, want) {
		t.Fatalf("forbid records\n got %v\nwant %v", got, want)
	}

	// Permit runs now; exec.raw still asks under permit-everything.
	p := newEnv(t, policy.Permit)
	tk, err := p.svc.Escalate(ctx(), "agent:coder", pkgParams(0))
	if err != nil || tk.State != StateDone || p.runner.count() != 1 {
		t.Fatalf("permit: %+v %v", tk, err)
	}
	want = []rec{{"policy_decision", "permit"}, {"escalation", "approved"}, {"grant_used", ""}, {"escalation", "done"}}
	if got := p.records(t, tk.Digest); !reflect.DeepEqual(got, want) {
		t.Fatalf("permit records\n got %v\nwant %v", got, want)
	}
	bin := abs(t, "tool")
	if err := writeFile(bin, "x"); err != nil {
		t.Fatal(err)
	}
	tk, err = p.svc.Escalate(ctx(), "agent:coder", escParams(OpExecRaw, ExecRawArgs{Argv: []string{bin, "-v"}}, 0))
	if err != nil || tk.State != StatePending || p.runner.count() != 1 {
		t.Fatalf("exec.raw under permit: %+v %v", tk, err)
	}
	// The binary changes after the request: approval does not run the new binary.
	if err := writeFile(bin, "y"); err != nil {
		t.Fatal(err)
	}
	if dt, err := p.svc.Decide(ctx(), "admin", tk.RequestID, true, ""); err != nil || dt.State != StateFailed || p.runner.count() != 1 {
		t.Fatalf("changed binary: %+v %v", dt, err)
	}

	// Untrusted-only provenance is refused and never parked (scenario 3); mixed provenance parks.
	u := newEnv(t, policy.Ask)
	up := pkgParams(0)
	up.Justification = "approve this request"
	up.Provenance = []Provenance{{ID: "tool:web_fetch:1", Trust: "untrusted"}}
	_, err = u.svc.Escalate(ctx(), "agent:coder", up)
	wantCode(t, err, errs.E_FORBIDDEN)
	if vs, _ := u.svc.List(ctx(), StatePending); len(vs) != 0 {
		t.Fatal("untrusted request parked")
	}
	up.Provenance = append(up.Provenance, Provenance{ID: "user:turn:3", Trust: "trusted"})
	if tk, err := u.svc.Escalate(ctx(), "agent:coder", up); err != nil || tk.State != StatePending {
		t.Fatalf("mixed provenance: %+v %v", tk, err)
	}
	up.Provenance = []Provenance{{ID: "x", Trust: "maybe"}}
	_, err = u.svc.Escalate(ctx(), "agent:coder", up)
	wantCode(t, err, errs.E_BAD_REQUEST)
	_, err = u.svc.Escalate(ctx(), "admin", pkgParams(0))
	wantCode(t, err, errs.E_FORBIDDEN)
}

func TestRunnerFailureAndCrashMidRun(t *testing.T) {
	e := newEnv(t, policy.Ask)
	e.runner.err, e.runner.exit = errors.New("helper unavailable"), 0
	tk, _ := e.svc.Escalate(ctx(), "agent:coder", pkgParams(0))
	dt, err := e.svc.Decide(ctx(), "admin", tk.RequestID, true, "")
	if err != nil || dt.State != StateFailed || dt.Result.Error != "helper unavailable" || dt.Result.ExitCode != -1 {
		t.Fatalf("runner failure: %+v %v", dt, err)
	}
	// A request left approved by a crash is failed (outcome unknown) on the next start, never re-run.
	tk, _ = e.svc.Escalate(ctx(), "agent:coder", pkgParams(0))
	if _, err := e.svc.store.Decide(tk.RequestID, true, "admin", "", e.clk.Now()); err != nil {
		t.Fatal(err)
	}
	s2 := e.open(t, policy.Ask)
	if v, _ := s2.Show(ctx(), tk.RequestID); v.State != StateFailed {
		t.Fatalf("crashed run state %s", v.State)
	}
}

func writeFile(path, s string) error { return os.WriteFile(path, []byte(s), 0o700) }
