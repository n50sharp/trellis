package audit_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/gowebpki/jcs"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
)

func openLedger(t *testing.T) *ledger.Writer {
	t.Helper()
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "m-test")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	t.Cleanup(func() { _ = w.Close() })
	return w
}

func newRecorder(t *testing.T, w *ledger.Writer, opts ...audit.Option) *audit.Recorder {
	t.Helper()
	rec, err := audit.NewRecorder(w, opts...)
	if err != nil {
		t.Fatalf("NewRecorder: %v", err)
	}
	return rec
}

func loadEngine(t *testing.T) *policy.Engine {
	t.Helper()
	b, err := policy.LoadBundleFromDir(filepath.Join("..", "..", "..", "policy"))
	if err != nil {
		t.Fatalf("LoadBundleFromDir: %v", err)
	}
	eng, err := policy.NewEngine(b)
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}
	return eng
}

func sampleMeta(grantID string) audit.Meta {
	return audit.Meta{
		Actor:     "agent:coder",
		OSUser:    "trellis-coder",
		PID:       4242,
		Exe:       "/usr/lib/trellis/node",
		GrantID:   grantID,
		AgentID:   "coder",
		SessionID: "s-1",
	}
}

func readAll(t *testing.T, w *ledger.Writer) []ledger.Event {
	t.Helper()
	evs, err := w.Read(1, 0)
	if err != nil {
		t.Fatalf("ledger.Read: %v", err)
	}
	return evs
}

// expectedDigest computes "sha256:<hex>" of the JCS of v independently of the package.
func expectedDigest(t *testing.T, v any) string {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	canon, err := jcs.Transform(raw)
	if err != nil {
		t.Fatalf("jcs: %v", err)
	}
	sum := sha256.Sum256(canon)
	return "sha256:" + hex.EncodeToString(sum[:])
}

// TestEachKindRoundTrips writes every audit kind and reads it back through ledger.Read
// with the exact typed payload and common audit fields (E22-S01).
func TestEachKindRoundTrips(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	w := openLedger(t)
	rec := newRecorder(t, w)

	type tc struct {
		kind    string
		meta    audit.Meta
		payload any
		write   func(audit.Meta) (ledger.Receipt, error)
		decode  func(ledger.Event) (any, audit.Audit, error)
	}

	pd := audit.PolicyDecision{Action: "fs.write", Resource: policy.Resource{Path: "/etc/hosts"}, Decision: "ask", PolicyIDs: []string{}, BundleVersion: "v1"}
	esc := audit.Escalation{EscalationID: "esc-1", Op: "pkg.install", Digest: "sha256:" + strings.Repeat("a", 64), Justification: "need jq", State: "pending"}
	gu := audit.GrantUsed{GrantID: "g-1", Digest: "sha256:" + strings.Repeat("b", 64), OSUser: "root", PID: 999, Exe: "/usr/bin/apt-get", ExitCode: 0, TranscriptRef: "sha256:" + strings.Repeat("c", 64)}
	apReq := audit.Approval{RequestID: "r-1", Digest: "sha256:" + strings.Repeat("d", 64), Risk: "high", Reason: "escalation"}
	apDec := audit.Approval{RequestID: "r-1", Digest: "sha256:" + strings.Repeat("d", 64), Risk: "high", Approver: "human:owner", Reason: "approved"}
	apExp := audit.Approval{RequestID: "r-2", Digest: "sha256:" + strings.Repeat("e", 64), Risk: "low", Reason: "ttl elapsed"}
	join := audit.Membership{NodeID: "m-2", Outcome: "accepted", Reason: "valid token", By: "human:owner"}
	revoke := audit.Membership{NodeID: "m-3", Outcome: "revoked", Reason: "lost laptop", By: "human:owner"}
	scope := audit.Membership{NodeID: "m-2", Outcome: "refused", Reason: "scope not allowed", By: "core"}
	pub := audit.PolicyVersion{Version: "7", Hash: "sha256:" + strings.Repeat("f", 64), By: "human:owner", Parent: "6"}
	app := audit.PolicyVersion{Version: "7", Hash: "sha256:" + strings.Repeat("f", 64), By: "core", Parent: "6"}
	stopSet := audit.Stop{Scope: "node", By: "human:owner", KillInflight: true}
	stopClr := audit.Stop{Scope: "fleet", By: "human:owner", KillInflight: false}
	cfg := audit.ConfigChange{File: "egress.toml", Key: "profiles.default", OldHash: "sha256:" + strings.Repeat("1", 64), NewHash: "sha256:" + strings.Repeat("2", 64), By: "human:owner"}
	deg := audit.Health{What: "fleet_link", Since: "2026-11-20T10:00:00Z", Detail: "nats unreachable"}
	recov := audit.Health{What: "fleet_link", Since: "2026-11-20T10:05:00Z", Detail: "reconnected"}
	guard := audit.GuardNotice{Kind: "denial_breaker", Detail: "5 denials in 60s"}

	dec := func(fn func(ledger.Event) (any, audit.Audit, error)) func(ledger.Event) (any, audit.Audit, error) {
		return fn
	}
	cases := []tc{
		{events.KindPolicyDecision, sampleMeta(""), pd,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.PolicyDecision(ctx, m, pd) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.PolicyDecision](e) })},
		{events.KindEscalation, sampleMeta(""), esc,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.Escalation(ctx, m, esc) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.Escalation](e) })},
		{events.KindGrantUsed, sampleMeta("g-1"), gu,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.GrantUsed(ctx, m, gu) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.GrantUsed](e) })},
		{events.KindApprovalRequested, sampleMeta(""), apReq,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.ApprovalRequested(ctx, m, apReq) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.Approval](e) })},
		{events.KindApprovalDecided, sampleMeta("g-9"), apDec,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.ApprovalDecided(ctx, m, apDec) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.Approval](e) })},
		{events.KindApprovalExpired, sampleMeta(""), apExp,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.ApprovalExpired(ctx, m, apExp) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.Approval](e) })},
		{events.KindJoin, sampleMeta(""), join,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.Join(ctx, m, join) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.Membership](e) })},
		{events.KindRevoke, sampleMeta(""), revoke,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.Revoke(ctx, m, revoke) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.Membership](e) })},
		{events.KindScopeChange, sampleMeta(""), scope,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.ScopeChange(ctx, m, scope) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.Membership](e) })},
		{events.KindPolicyPublished, sampleMeta(""), pub,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.PolicyPublished(ctx, m, pub) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.PolicyVersion](e) })},
		{events.KindPolicyApplied, sampleMeta(""), app,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.PolicyApplied(ctx, m, app) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.PolicyVersion](e) })},
		{events.KindStopSet, sampleMeta(""), stopSet,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.StopSet(ctx, m, stopSet) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.Stop](e) })},
		{events.KindStopCleared, sampleMeta(""), stopClr,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.StopCleared(ctx, m, stopClr) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.Stop](e) })},
		{events.KindConfigChange, sampleMeta(""), cfg,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.ConfigChange(ctx, m, cfg) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.ConfigChange](e) })},
		{events.KindDegraded, sampleMeta(""), deg,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.Degraded(ctx, m, deg) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.Health](e) })},
		{events.KindRecovered, sampleMeta(""), recov,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.Recovered(ctx, m, recov) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.Health](e) })},
		{events.KindGuardNotice, sampleMeta(""), guard,
			func(m audit.Meta) (ledger.Receipt, error) { return rec.GuardNotice(ctx, m, guard) },
			dec(func(e ledger.Event) (any, audit.Audit, error) { return audit.Decode[audit.GuardNotice](e) })},
	}

	receipts := make([]ledger.Receipt, len(cases))
	for i, c := range cases {
		r, err := c.write(c.meta)
		if err != nil {
			t.Fatalf("%s: write: %v", c.kind, err)
		}
		receipts[i] = r
	}

	evs := readAll(t, w)
	if len(evs) != len(cases) {
		t.Fatalf("ledger has %d events, want %d", len(evs), len(cases))
	}
	for i, c := range cases {
		ev := evs[i]
		if ev.Seq != receipts[i].Seq || ev.EventID != receipts[i].EventID {
			t.Errorf("%s: receipt %+v does not match event seq=%d id=%s", c.kind, receipts[i], ev.Seq, ev.EventID)
		}
		if ev.Kind != c.kind {
			t.Errorf("event %d kind = %q, want %q", i, ev.Kind, c.kind)
		}
		if !events.Valid(ev.Kind) {
			t.Errorf("event %d kind %q is not a known events kind", i, ev.Kind)
		}
		if ev.Sensitivity != ledger.SensitivityInternal {
			t.Errorf("%s: sensitivity = %q, want internal", c.kind, ev.Sensitivity)
		}
		if ev.Principal != c.meta.Actor {
			t.Errorf("%s: principal = %q, want %q", c.kind, ev.Principal, c.meta.Actor)
		}
		if ev.AgentID != c.meta.AgentID || ev.SessionID != c.meta.SessionID {
			t.Errorf("%s: agent/session = %q/%q", c.kind, ev.AgentID, ev.SessionID)
		}
		if !json.Valid(ev.Payload) {
			t.Fatalf("%s: payload is not JSON: %q", c.kind, ev.Payload)
		}
		canon, err := jcs.Transform(ev.Payload)
		if err != nil || string(canon) != string(ev.Payload) {
			t.Errorf("%s: payload is not stored as JCS", c.kind)
		}

		got, a, err := c.decode(ev)
		if err != nil {
			t.Fatalf("%s: decode: %v", c.kind, err)
		}
		if !reflect.DeepEqual(got, c.payload) {
			t.Errorf("%s: payload round trip\n got  %#v\n want %#v", c.kind, got, c.payload)
		}
		wantAudit := audit.Audit{
			Actor:        c.meta.Actor,
			OSUser:       c.meta.OSUser,
			PID:          c.meta.PID,
			Exe:          c.meta.Exe,
			ActionDigest: expectedDigest(t, c.payload),
			GrantID:      c.meta.GrantID,
		}
		if a != wantAudit {
			t.Errorf("%s: audit fields\n got  %+v\n want %+v", c.kind, a, wantAudit)
		}

		// Every spec payload field of the kind is present at the top level of the JSON object.
		var obj map[string]json.RawMessage
		if err := json.Unmarshal(ev.Payload, &obj); err != nil {
			t.Fatalf("%s: unmarshal: %v", c.kind, err)
		}
		for _, f := range events.PayloadFields(c.kind) {
			if _, ok := obj[f]; !ok && f != "approver" && f != "expires_at" {
				t.Errorf("%s: payload missing spec field %q", c.kind, f)
			}
		}
		var auditObj map[string]json.RawMessage
		if err := json.Unmarshal(obj["audit"], &auditObj); err != nil {
			t.Fatalf("%s: audit object: %v", c.kind, err)
		}
		for _, f := range []string{"actor", "os_user", "pid", "exe", "action_digest"} {
			if _, ok := auditObj[f]; !ok {
				t.Errorf("%s: audit object missing %q", c.kind, f)
			}
		}
		if _, ok := auditObj["grant_id"]; ok != (c.meta.GrantID != "") {
			t.Errorf("%s: grant_id presence = %v, want %v", c.kind, ok, c.meta.GrantID != "")
		}
	}

	if err := w.Verify(1); err != nil {
		t.Fatalf("Verify: %v", err)
	}
}

func TestDecodeRejectsWrongKind(t *testing.T) {
	t.Parallel()
	w := openLedger(t)
	rec := newRecorder(t, w)
	if _, err := rec.StopSet(context.Background(), sampleMeta(""), audit.Stop{Scope: "node", By: "human:owner"}); err != nil {
		t.Fatal(err)
	}
	evs := readAll(t, w)
	if _, _, err := audit.Decode[audit.Health](evs[0]); err == nil {
		t.Fatal("Decode[Health] of a stop_set event succeeded, want kind mismatch error")
	}
}

func TestExplicitActionDigestAndKeyOrderStability(t *testing.T) {
	t.Parallel()
	a1 := json.RawMessage(`{"op":"pkg.install","args":{"name":"jq","version":"1.7"},"node":"m-1"}`)
	a2 := json.RawMessage(`{"node":"m-1","args":{"version":"1.7","name":"jq"},"op":"pkg.install"}`)
	d1, err := audit.ActionDigest(a1)
	if err != nil {
		t.Fatal(err)
	}
	d2, err := audit.ActionDigest(a2)
	if err != nil {
		t.Fatal(err)
	}
	if d1 != d2 {
		t.Fatalf("digest changed under key reordering: %s vs %s", d1, d2)
	}
	m := map[string]any{"args": map[string]any{"name": "jq", "version": "1.7"}, "node": "m-1", "op": "pkg.install"}
	d3, err := audit.ActionDigest(m)
	if err != nil {
		t.Fatal(err)
	}
	if d3 != d1 {
		t.Fatalf("map digest %s != raw digest %s", d3, d1)
	}
	if !strings.HasPrefix(d1, "sha256:") || len(d1) != len("sha256:")+64 {
		t.Fatalf("digest format %q", d1)
	}
	want := sha256.Sum256([]byte(`{"args":{"name":"jq","version":"1.7"},"node":"m-1","op":"pkg.install"}`))
	if d1 != "sha256:"+hex.EncodeToString(want[:]) {
		t.Fatalf("digest %s is not sha256 of the JCS form", d1)
	}
	other, _ := audit.ActionDigest(json.RawMessage(`{"op":"pkg.remove"}`))
	if other == d1 {
		t.Fatal("different actions produced the same digest")
	}

	// An explicit Meta.Action is what gets digested, regardless of key order.
	w := openLedger(t)
	rec := newRecorder(t, w)
	ctx := context.Background()
	esc := audit.Escalation{EscalationID: "e", Op: "pkg.install", Digest: d1, Justification: "j", State: "pending"}
	m1 := sampleMeta("")
	m1.Action = a1
	m2 := sampleMeta("")
	m2.Action = a2
	if _, err := rec.Escalation(ctx, m1, esc); err != nil {
		t.Fatal(err)
	}
	if _, err := rec.Escalation(ctx, m2, esc); err != nil {
		t.Fatal(err)
	}
	evs := readAll(t, w)
	_, au1, err := audit.Decode[audit.Escalation](evs[0])
	if err != nil {
		t.Fatal(err)
	}
	_, au2, err := audit.Decode[audit.Escalation](evs[1])
	if err != nil {
		t.Fatal(err)
	}
	if au1.ActionDigest != d1 || au2.ActionDigest != d1 {
		t.Fatalf("recorded digests %s / %s, want %s", au1.ActionDigest, au2.ActionDigest, d1)
	}
}

func TestPolicyDecisionDigestIsOfRequest(t *testing.T) {
	t.Parallel()
	w := openLedger(t)
	rec := newRecorder(t, w)
	eng := loadEngine(t)
	req := audit.Request{
		Meta: sampleMeta(""),
		Policy: policy.Request{
			Principal: "agent:coder", Action: "net.request",
			Resource: policy.Resource{Host: "169.254.169.254"},
			Context:  policy.Context{Risk: 2, WorkspaceRoot: "/srv/trellis/ws/coder"},
		},
	}
	d := audit.DecideAndRecord(eng, rec, req)
	if d.Effect != policy.Forbid {
		t.Fatalf("decision = %s, want forbid", d.Effect)
	}
	evs := readAll(t, w)
	if len(evs) != 1 {
		t.Fatalf("got %d events, want 1", len(evs))
	}
	p, a, err := audit.Decode[audit.PolicyDecision](evs[0])
	if err != nil {
		t.Fatal(err)
	}
	if a.ActionDigest != expectedDigest(t, req.Policy) {
		t.Errorf("action digest %s is not the digest of the policy request", a.ActionDigest)
	}
	want := audit.PolicyDecision{
		Action: "net.request", Resource: req.Policy.Resource, Decision: "forbid",
		PolicyIDs: d.PolicyIDs, BundleVersion: d.BundleVersion,
	}
	if !reflect.DeepEqual(p, want) {
		t.Errorf("payload %#v, want %#v", p, want)
	}
	if len(p.PolicyIDs) == 0 {
		t.Error("forbid record has no policy ids")
	}
}

func permitReq() audit.Request {
	return audit.Request{
		Meta: sampleMeta(""),
		Policy: policy.Request{
			Principal: "agent:coder", Action: "fs.read",
			Resource: policy.Resource{Path: "/srv/trellis/ws/coder/README.md"},
			Context:  policy.Context{Risk: 1, WorkspaceRoot: "/srv/trellis/ws/coder"},
		},
	}
}

func forbidReq() audit.Request {
	return audit.Request{
		Meta: sampleMeta(""),
		Policy: policy.Request{
			Principal: "agent:coder", Action: "secret.read",
			Resource: policy.Resource{Path: "vault:anthropic_api_key"},
			Context:  policy.Context{Risk: 1, WorkspaceRoot: "/srv/trellis/ws/coder"},
		},
	}
}

func askReq() audit.Request {
	return audit.Request{
		Meta: sampleMeta(""),
		Policy: policy.Request{
			Principal: "agent:coder", Action: "fs.write",
			Resource: policy.Resource{Path: "/etc/hosts"},
			Context:  policy.Context{Risk: 2, WorkspaceRoot: "/srv/trellis/ws/coder"},
		},
	}
}

func countDecisions(t *testing.T, w *ledger.Writer) map[string]int {
	t.Helper()
	out := map[string]int{}
	for _, ev := range readAll(t, w) {
		if ev.Kind != events.KindPolicyDecision {
			t.Fatalf("unexpected kind %q", ev.Kind)
		}
		p, _, err := audit.Decode[audit.PolicyDecision](ev)
		if err != nil {
			t.Fatal(err)
		}
		out[p.Decision]++
	}
	return out
}

func TestSamplingDefaultN20(t *testing.T) {
	t.Parallel()
	w := openLedger(t)
	rec := newRecorder(t, w)
	if rec.PermitSampleN() != audit.DefaultPermitSampleN || audit.DefaultPermitSampleN != 20 {
		t.Fatalf("default N = %d, want 20", rec.PermitSampleN())
	}
	eng := loadEngine(t)
	for i := 0; i < 100; i++ {
		if d := audit.DecideAndRecord(eng, rec, permitReq()); d.Effect != policy.Permit {
			t.Fatalf("permit request decided %s", d.Effect)
		}
	}
	for i := 0; i < 7; i++ {
		if d := audit.DecideAndRecord(eng, rec, forbidReq()); d.Effect != policy.Forbid {
			t.Fatalf("forbid request decided %s", d.Effect)
		}
	}
	for i := 0; i < 9; i++ {
		if d := audit.DecideAndRecord(eng, rec, askReq()); d.Effect != policy.Ask {
			t.Fatalf("ask request decided %s", d.Effect)
		}
	}
	got := countDecisions(t, w)
	want := map[string]int{"permit": 5, "forbid": 7, "ask": 9}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("recorded decisions = %v, want %v", got, want)
	}
	// Sampled permits carry the sample rate so an audit view can extrapolate.
	for _, ev := range readAll(t, w) {
		var obj map[string]json.RawMessage
		_ = json.Unmarshal(ev.Payload, &obj)
		p, _, _ := audit.Decode[audit.PolicyDecision](ev)
		_, has := obj["sample_n"]
		if p.Decision == "permit" && (!has || string(obj["sample_n"]) != "20") {
			t.Errorf("permit record sample_n = %s, want 20", obj["sample_n"])
		}
		if p.Decision != "permit" && has {
			t.Errorf("%s record must not carry sample_n", p.Decision)
		}
	}
}

func TestSamplingConfigurableAndDeterministic(t *testing.T) {
	t.Parallel()
	eng := loadEngine(t)
	for _, tc := range []struct{ n, permits, want int }{
		{1, 13, 13},
		{3, 10, 4}, // permits 1, 4, 7, 10
		{7, 100, 15},
		{20, 19, 1},
		{20, 21, 2},
		{0, 40, 2}, // 0 means default (20)
	} {
		w := openLedger(t)
		rec := newRecorder(t, w, audit.WithPermitSampleN(tc.n))
		for i := 0; i < tc.permits; i++ {
			audit.DecideAndRecord(eng, rec, permitReq())
		}
		if got := countDecisions(t, w)["permit"]; got != tc.want {
			t.Errorf("N=%d permits=%d: recorded %d, want %d", tc.n, tc.permits, got, tc.want)
		}
	}
}

func TestRecordDecisionReportsSampling(t *testing.T) {
	t.Parallel()
	w := openLedger(t)
	rec := newRecorder(t, w, audit.WithPermitSampleN(2))
	ctx := context.Background()
	permit := policy.Decision{Effect: policy.Permit, PolicyIDs: []string{"p"}, BundleVersion: "v"}
	var recorded []bool
	for i := 0; i < 4; i++ {
		_, ok, err := rec.RecordDecision(ctx, sampleMeta(""), permitReq().Policy, permit)
		if err != nil {
			t.Fatal(err)
		}
		recorded = append(recorded, ok)
	}
	if !reflect.DeepEqual(recorded, []bool{true, false, true, false}) {
		t.Fatalf("permit sampling pattern = %v", recorded)
	}
	for _, eff := range []policy.Effect{policy.Forbid, policy.Ask, policy.Effect("weird")} {
		_, ok, err := rec.RecordDecision(ctx, sampleMeta(""), askReq().Policy, policy.Decision{Effect: eff})
		if err != nil || !ok {
			t.Fatalf("%s not recorded: ok=%v err=%v", eff, ok, err)
		}
	}
}

func TestDecideAndRecordFailsClosed(t *testing.T) {
	t.Parallel()
	eng := loadEngine(t)

	// Nil engine: forbid, and the refusal itself is recorded.
	w := openLedger(t)
	rec := newRecorder(t, w)
	if d := audit.DecideAndRecord(nil, rec, permitReq()); d.Effect != policy.Forbid {
		t.Fatalf("nil engine decision = %s, want forbid", d.Effect)
	}
	if got := countDecisions(t, w); got["forbid"] != 1 {
		t.Fatalf("nil engine refusal not recorded: %v", got)
	}

	// Nil recorder: forbid (privileged actions must be auditable).
	if d := audit.DecideAndRecord(eng, nil, permitReq()); d.Effect != policy.Forbid {
		t.Fatalf("nil recorder decision = %s, want forbid", d.Effect)
	}

	// A sampled permit whose record cannot be written is turned into forbid.
	w2, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "m-test")
	if err != nil {
		t.Fatal(err)
	}
	rec2 := newRecorder(t, w2)
	_ = w2.Close()
	d := audit.DecideAndRecord(eng, rec2, permitReq())
	if d.Effect != policy.Forbid || len(d.Errors) == 0 {
		t.Fatalf("unrecordable permit = %+v, want forbid with error", d)
	}
}

func TestMetaValidation(t *testing.T) {
	t.Parallel()
	w := openLedger(t)
	rec := newRecorder(t, w)
	ctx := context.Background()
	m := sampleMeta("")
	m.Actor = ""
	if _, err := rec.StopSet(ctx, m, audit.Stop{Scope: "node", By: "x"}); err == nil {
		t.Fatal("empty actor accepted")
	}
	m = sampleMeta("")
	m.Action = func() {}
	if _, err := rec.StopSet(ctx, m, audit.Stop{Scope: "node", By: "x"}); err == nil {
		t.Fatal("unmarshalable action accepted")
	}
	if len(readAll(t, w)) != 0 {
		t.Fatal("invalid records reached the ledger")
	}
	if _, err := audit.NewRecorder(nil); err == nil {
		t.Fatal("NewRecorder(nil) succeeded")
	}
}

func TestVerifyAfter1000Records(t *testing.T) {
	t.Parallel()
	w := openLedger(t)
	rec := newRecorder(t, w, audit.WithPermitSampleN(1))
	eng := loadEngine(t)
	ctx := context.Background()
	reqs := []audit.Request{permitReq(), forbidReq(), askReq()}
	for i := 0; i < 1000; i++ {
		switch i % 4 {
		case 3:
			if _, err := rec.GuardNotice(ctx, sampleMeta(""), audit.GuardNotice{Kind: "loop", Detail: "n=" + string(rune('a'+i%26))}); err != nil {
				t.Fatal(err)
			}
		default:
			audit.DecideAndRecord(eng, rec, reqs[i%4])
		}
	}
	seq, _ := w.Head()
	if seq != 1000 {
		t.Fatalf("head seq = %d, want 1000", seq)
	}
	if err := w.Verify(1); err != nil {
		t.Fatalf("Verify after 1000 records: %v", err)
	}
}

func TestConcurrentSamplingIsExact(t *testing.T) {
	t.Parallel()
	w := openLedger(t)
	rec := newRecorder(t, w, audit.WithPermitSampleN(10))
	eng := loadEngine(t)
	done := make(chan struct{})
	for g := 0; g < 4; g++ {
		go func() {
			for i := 0; i < 50; i++ {
				audit.DecideAndRecord(eng, rec, permitReq())
			}
			done <- struct{}{}
		}()
	}
	for g := 0; g < 4; g++ {
		<-done
	}
	if got := countDecisions(t, w)["permit"]; got != 20 {
		t.Fatalf("200 concurrent permits at N=10 recorded %d, want 20", got)
	}
	if err := w.Verify(1); err != nil {
		t.Fatal(err)
	}
}
