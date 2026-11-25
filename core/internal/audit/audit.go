// Package audit records privileged actions as hash-chained ledger events.
//
// Specification references:
//   - docs/spec/01-prd.md story E22-S01 (every privileged action recorded with actor, OS user, process,
//     binary, action digest and grant id; non-effect events recorded too)
//   - docs/spec/05-design.md section 3.2 (event kinds and payload fields), section 3.1 (ledger.db),
//     section 1 (JCS wherever bytes are hashed), section 6.3 (core packages)
//   - docs/spec/05-design.md section 3.2 policy_decision row: sampled for permits, always for forbid and ask
//
// Payload layout. Each record's payload is a JCS JSON object holding the kind's spec fields at the top level
// (section 3.2) plus one "audit" object with the E22-S01 fields:
//
//	{ <kind fields>..., "audit": { "actor", "os_user", "pid", "exe", "action_digest", "grant_id"? } }
//
// The audit object is nested so it never collides with kind fields of the same name (grant_used has its own
// os_user/pid/exe describing the process that ran under the grant). action_digest is "sha256:<hex>" of the JCS
// of Meta.Action, or of the kind payload itself when no explicit action is given. Records are written with
// sensitivity "internal".
package audit

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sync"

	"github.com/gowebpki/jcs"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
)

// DefaultPermitSampleN is the default 1-in-N sampling rate for permit policy decisions.
const DefaultPermitSampleN = 20

// Meta identifies who performed a privileged action and what the action was (E22-S01).
type Meta struct {
	// Actor is the principal that performed the action ("agent:coder", "human:<login>", "core").
	// It is also written to the ledger principal column. Required.
	Actor string
	// OSUser, PID and Exe describe the OS process of the actor (from peer credentials).
	OSUser string
	PID    int
	Exe    string
	// GrantID is the approval grant the action ran under, if any.
	GrantID string
	// Action is the action whose digest is recorded. When nil, the kind payload itself is digested.
	Action any
	// Optional ledger header columns.
	AgentID   string
	SessionID string
	TurnID    string
}

// Audit is the common "audit" object carried by every record.
type Audit struct {
	Actor        string `json:"actor"`
	OSUser       string `json:"os_user"`
	PID          int    `json:"pid"`
	Exe          string `json:"exe"`
	ActionDigest string `json:"action_digest"`
	GrantID      string `json:"grant_id,omitempty"`
}

// PolicyDecision is the policy_decision payload (K4, E10-S01).
type PolicyDecision struct {
	Action        string          `json:"action"`
	Resource      policy.Resource `json:"resource"`
	Decision      string          `json:"decision"`
	PolicyIDs     []string        `json:"policy_ids"`
	BundleVersion string          `json:"bundle_version"`
	// SampleN is set on sampled permit records: this record stands for N permits.
	SampleN int `json:"sample_n,omitempty"`
}

// Escalation is the escalation payload (K5, E05-S06).
type Escalation struct {
	EscalationID  string `json:"escalation_id"`
	Op            string `json:"op"`
	Digest        string `json:"digest"`
	Justification string `json:"justification"`
	State         string `json:"state"`
}

// GrantUsed is the grant_used payload (K5, E22-S01). OSUser, PID and Exe describe the process that ran
// under the grant.
type GrantUsed struct {
	GrantID       string `json:"grant_id"`
	Digest        string `json:"digest"`
	OSUser        string `json:"os_user"`
	PID           int    `json:"pid"`
	Exe           string `json:"exe"`
	ExitCode      int    `json:"exit_code"`
	TranscriptRef string `json:"transcript_ref"`
}

// Approval is the approval_requested / approval_decided / approval_expired payload (K15, E29-S02).
type Approval struct {
	RequestID string `json:"request_id"`
	Digest    string `json:"digest"`
	Risk      string `json:"risk"`
	Approver  string `json:"approver,omitempty"`
	Reason    string `json:"reason"`
	ExpiresAt string `json:"expires_at,omitempty"` // approval_requested only (RFC 3339, spec 010 T121)
}

// Membership is the join / revoke / scope_change payload (K13, E12).
type Membership struct {
	NodeID  string `json:"node_id"`
	Outcome string `json:"outcome"`
	Reason  string `json:"reason"`
	By      string `json:"by"`
}

// PolicyVersion is the policy_published / policy_applied payload (K15, K4, E10-S03). Note, RollbackOf, Golden and
// Files are the publish fields; Result and Error the apply fields (schema/v1/events.json). Every field is always
// written so readers see the full spec shape (unset ones as "" / null).
type PolicyVersion struct {
	Version    string           `json:"version"`
	Hash       string           `json:"hash"`
	By         string           `json:"by"`
	Parent     string           `json:"parent"`
	Note       string           `json:"note"`
	RollbackOf string           `json:"rollback_of"`
	Golden     map[string]any   `json:"golden"`
	Files      []map[string]any `json:"files"`
	Result     string           `json:"result"`
	Error      string           `json:"error"`
}

// Stop is the stop_set / stop_cleared payload (K10, E27).
type Stop struct {
	Scope        string `json:"scope"`
	By           string `json:"by"`
	KillInflight bool   `json:"kill_inflight"`
}

// ConfigChange is the config_change payload (K2, A1, E22-S01).
type ConfigChange struct {
	File    string `json:"file"`
	Key     string `json:"key"`
	OldHash string `json:"old_hash"`
	NewHash string `json:"new_hash"`
	By      string `json:"by"`
}

// Health is the degraded / recovered payload (K8, K10, E26-S03).
type Health struct {
	What   string `json:"what"`
	Since  string `json:"since"`
	Detail string `json:"detail"`
}

// GuardNotice is the guard_notice payload (A3, K4, E04-S04, E20-S03).
type GuardNotice struct {
	Kind   string `json:"kind"`
	Detail string `json:"detail"`
}

// Recorder writes audit records to the core ledger.
type Recorder struct {
	w        *ledger.Writer
	sampleN  uint64
	mu       sync.Mutex
	permitNo uint64
}

// Option configures a Recorder.
type Option func(*Recorder)

// WithPermitSampleN records 1 in n permit decisions. n <= 0 selects DefaultPermitSampleN; n == 1 records all.
func WithPermitSampleN(n int) Option {
	return func(r *Recorder) {
		if n > 0 {
			r.sampleN = uint64(n)
		}
	}
}

// NewRecorder returns a Recorder appending to w.
func NewRecorder(w *ledger.Writer, opts ...Option) (*Recorder, error) {
	if w == nil {
		return nil, errs.New(errs.EInternal, "audit: nil ledger writer")
	}
	r := &Recorder{w: w, sampleN: DefaultPermitSampleN}
	for _, o := range opts {
		o(r)
	}
	return r, nil
}

// PermitSampleN returns the configured 1-in-N permit sampling rate.
func (r *Recorder) PermitSampleN() int { return int(r.sampleN) }

// ActionDigest returns "sha256:<hex>" of the JCS (RFC 8785) form of the JSON encoding of action.
func ActionDigest(action any) (string, error) {
	raw, err := json.Marshal(action)
	if err != nil {
		return "", fmt.Errorf("audit: encode action: %w", err)
	}
	canon, err := jcs.Transform(raw)
	if err != nil {
		return "", fmt.Errorf("audit: canonicalize action: %w", err)
	}
	sum := sha256.Sum256(canon)
	return "sha256:" + hex.EncodeToString(sum[:]), nil
}

// encode builds the JCS payload bytes: the kind fields plus the "audit" object.
func encode(meta Meta, payload any) ([]byte, error) {
	if meta.Actor == "" {
		return nil, errs.New(errs.EBadRequest, "audit: actor is required")
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("audit: encode payload: %w", err)
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(body, &obj); err != nil || obj == nil {
		return nil, errs.New(errs.EInternal, "audit: payload must encode as a JSON object")
	}
	if _, clash := obj["audit"]; clash {
		return nil, errs.New(errs.EInternal, `audit: payload must not define an "audit" field`)
	}

	var digest string
	if meta.Action != nil {
		digest, err = ActionDigest(meta.Action)
	} else {
		digest, err = ActionDigest(json.RawMessage(body))
	}
	if err != nil {
		return nil, errs.New(errs.EBadRequest, err.Error())
	}

	a, err := json.Marshal(Audit{
		Actor:        meta.Actor,
		OSUser:       meta.OSUser,
		PID:          meta.PID,
		Exe:          meta.Exe,
		ActionDigest: digest,
		GrantID:      meta.GrantID,
	})
	if err != nil {
		return nil, fmt.Errorf("audit: encode audit fields: %w", err)
	}
	obj["audit"] = a
	full, err := json.Marshal(obj)
	if err != nil {
		return nil, fmt.Errorf("audit: encode record: %w", err)
	}
	return jcs.Transform(full)
}

func (r *Recorder) record(ctx context.Context, kind string, meta Meta, payload any) (ledger.Receipt, error) {
	if r == nil || r.w == nil {
		return ledger.Receipt{}, errs.New(errs.EInternal, "audit: nil recorder")
	}
	if !events.Valid(kind) {
		return ledger.Receipt{}, errs.New(errs.EInternal, "audit: unknown event kind "+kind)
	}
	data, err := encode(meta, payload)
	if err != nil {
		return ledger.Receipt{}, err
	}
	rs, err := r.w.Append(ctx, []ledger.Event{{
		Kind:        kind,
		Principal:   meta.Actor,
		Sensitivity: ledger.SensitivityInternal,
		AgentID:     meta.AgentID,
		SessionID:   meta.SessionID,
		TurnID:      meta.TurnID,
		Payload:     data,
	}})
	if err != nil {
		return ledger.Receipt{}, fmt.Errorf("audit: append %s: %w", kind, err)
	}
	if len(rs) != 1 {
		return ledger.Receipt{}, errs.New(errs.EInternal, "audit: ledger returned no receipt")
	}
	return rs[0], nil
}

// Decode reads the typed payload and the audit object from a ledger event. It fails if the event kind
// does not belong to payload type T.
func Decode[T any](ev ledger.Event) (T, Audit, error) {
	var zero T
	if want, ok := kindsOf(any(&zero)); !ok || !contains(want, ev.Kind) {
		return zero, Audit{}, fmt.Errorf("audit: event kind %q does not decode as %T", ev.Kind, zero)
	}
	var p T
	if err := json.Unmarshal(ev.Payload, &p); err != nil {
		return zero, Audit{}, fmt.Errorf("audit: decode %s payload: %w", ev.Kind, err)
	}
	var wrap struct {
		Audit *Audit `json:"audit"`
	}
	if err := json.Unmarshal(ev.Payload, &wrap); err != nil {
		return zero, Audit{}, fmt.Errorf("audit: decode %s audit fields: %w", ev.Kind, err)
	}
	if wrap.Audit == nil {
		return zero, Audit{}, errors.New("audit: event " + ev.EventID + " has no audit object")
	}
	return p, *wrap.Audit, nil
}

func kindsOf(p any) ([]string, bool) {
	switch p.(type) {
	case *PolicyDecision:
		return []string{events.KindPolicyDecision}, true
	case *Escalation:
		return []string{events.KindEscalation}, true
	case *GrantUsed:
		return []string{events.KindGrantUsed}, true
	case *Approval:
		return []string{events.KindApprovalRequested, events.KindApprovalDecided, events.KindApprovalExpired}, true
	case *Membership:
		return []string{events.KindJoin, events.KindRevoke, events.KindScopeChange}, true
	case *PolicyVersion:
		return []string{events.KindPolicyPublished, events.KindPolicyApplied}, true
	case *Stop:
		return []string{events.KindStopSet, events.KindStopCleared}, true
	case *ConfigChange:
		return []string{events.KindConfigChange}, true
	case *Health:
		return []string{events.KindDegraded, events.KindRecovered}, true
	case *GuardNotice:
		return []string{events.KindGuardNotice}, true
	}
	return nil, false
}

func contains(xs []string, s string) bool {
	for _, x := range xs {
		if x == s {
			return true
		}
	}
	return false
}

// PolicyDecision records a policy_decision unconditionally. Use RecordDecision for the sampling rule.
func (r *Recorder) PolicyDecision(ctx context.Context, m Meta, p PolicyDecision) (ledger.Receipt, error) {
	return r.record(ctx, events.KindPolicyDecision, m, p)
}

// Escalation records an escalation state change.
func (r *Recorder) Escalation(ctx context.Context, m Meta, p Escalation) (ledger.Receipt, error) {
	return r.record(ctx, events.KindEscalation, m, p)
}

// GrantUsed records the use of an approval grant.
func (r *Recorder) GrantUsed(ctx context.Context, m Meta, p GrantUsed) (ledger.Receipt, error) {
	return r.record(ctx, events.KindGrantUsed, m, p)
}

// ApprovalRequested records a new approval request.
func (r *Recorder) ApprovalRequested(ctx context.Context, m Meta, p Approval) (ledger.Receipt, error) {
	return r.record(ctx, events.KindApprovalRequested, m, p)
}

// ApprovalDecided records an approval decision (approve or deny).
func (r *Recorder) ApprovalDecided(ctx context.Context, m Meta, p Approval) (ledger.Receipt, error) {
	return r.record(ctx, events.KindApprovalDecided, m, p)
}

// ApprovalExpired records an approval request that expired without a decision (non-effect event).
func (r *Recorder) ApprovalExpired(ctx context.Context, m Meta, p Approval) (ledger.Receipt, error) {
	return r.record(ctx, events.KindApprovalExpired, m, p)
}

// Join records a node join attempt, accepted or refused.
func (r *Recorder) Join(ctx context.Context, m Meta, p Membership) (ledger.Receipt, error) {
	return r.record(ctx, events.KindJoin, m, p)
}

// Revoke records a node revocation.
func (r *Recorder) Revoke(ctx context.Context, m Meta, p Membership) (ledger.Receipt, error) {
	return r.record(ctx, events.KindRevoke, m, p)
}

// ScopeChange records a node scope change, applied or refused.
func (r *Recorder) ScopeChange(ctx context.Context, m Meta, p Membership) (ledger.Receipt, error) {
	return r.record(ctx, events.KindScopeChange, m, p)
}

// PolicyPublished records a policy bundle publish.
func (r *Recorder) PolicyPublished(ctx context.Context, m Meta, p PolicyVersion) (ledger.Receipt, error) {
	return r.record(ctx, events.KindPolicyPublished, m, p)
}

// PolicyApplied records a policy bundle applied to the engine.
func (r *Recorder) PolicyApplied(ctx context.Context, m Meta, p PolicyVersion) (ledger.Receipt, error) {
	return r.record(ctx, events.KindPolicyApplied, m, p)
}

// StopSet records an emergency stop.
func (r *Recorder) StopSet(ctx context.Context, m Meta, p Stop) (ledger.Receipt, error) {
	return r.record(ctx, events.KindStopSet, m, p)
}

// StopCleared records an emergency stop being cleared.
func (r *Recorder) StopCleared(ctx context.Context, m Meta, p Stop) (ledger.Receipt, error) {
	return r.record(ctx, events.KindStopCleared, m, p)
}

// ConfigChange records a configuration change.
func (r *Recorder) ConfigChange(ctx context.Context, m Meta, p ConfigChange) (ledger.Receipt, error) {
	return r.record(ctx, events.KindConfigChange, m, p)
}

// Degraded records a transition into a degraded state (non-effect event).
func (r *Recorder) Degraded(ctx context.Context, m Meta, p Health) (ledger.Receipt, error) {
	return r.record(ctx, events.KindDegraded, m, p)
}

// Recovered records a recovery from a degraded state (non-effect event).
func (r *Recorder) Recovered(ctx context.Context, m Meta, p Health) (ledger.Receipt, error) {
	return r.record(ctx, events.KindRecovered, m, p)
}

// GuardNotice records a guard firing (loop, cap, budget, denial breaker).
func (r *Recorder) GuardNotice(ctx context.Context, m Meta, p GuardNotice) (ledger.Receipt, error) {
	return r.record(ctx, events.KindGuardNotice, m, p)
}

// shouldRecordPermit advances the deterministic permit counter and reports whether this permit is the
// sampled one: the 1st, (N+1)th, (2N+1)th, ... permit seen by this Recorder.
func (r *Recorder) shouldRecordPermit() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.permitNo++
	return (r.permitNo-1)%r.sampleN == 0
}

// RecordDecision applies the policy_decision sampling rule: forbid, ask and any unrecognized effect are
// always recorded; permits are recorded 1 in N. The action digest is of req unless m.Action is set.
// recorded reports whether a record was written.
func (r *Recorder) RecordDecision(ctx context.Context, m Meta, req policy.Request, d policy.Decision) (rc ledger.Receipt, recorded bool, err error) {
	if r == nil || r.w == nil {
		return ledger.Receipt{}, false, errs.New(errs.EInternal, "audit: nil recorder")
	}
	p := PolicyDecision{
		Action:        req.Action,
		Resource:      req.Resource,
		Decision:      string(d.Effect),
		PolicyIDs:     d.PolicyIDs,
		BundleVersion: d.BundleVersion,
	}
	if p.PolicyIDs == nil {
		p.PolicyIDs = []string{}
	}
	if d.Effect == policy.Permit {
		if !r.shouldRecordPermit() {
			return ledger.Receipt{}, false, nil
		}
		p.SampleN = int(r.sampleN)
	}
	if m.Action == nil {
		m.Action = req
	}
	rc, err = r.PolicyDecision(ctx, m, p)
	if err != nil {
		return ledger.Receipt{}, false, err
	}
	return rc, true, nil
}

// Request is the input of DecideAndRecord: the policy request and who is making it.
type Request struct {
	Meta   Meta
	Policy policy.Request
}

// DecideAndRecord decides req with engine and records the decision per the sampling rule.
//
// It fails closed: a nil engine yields Forbid (and that refusal is recorded), a nil recorder yields Forbid,
// and a decision whose required record cannot be written is returned as Forbid with the error appended to
// Decision.Errors.
func DecideAndRecord(engine *policy.Engine, rec *Recorder, req Request) policy.Decision {
	var d policy.Decision
	if engine == nil {
		d = policy.Decision{
			Effect:    policy.Forbid,
			Reasons:   []string{},
			PolicyIDs: []string{},
			Errors:    []string{"audit: no policy engine"},
		}
	} else {
		d = engine.Decide(req.Policy)
	}
	if rec == nil || rec.w == nil {
		return failClosed(d, "audit: no recorder; privileged decisions must be audited")
	}
	if _, _, err := rec.RecordDecision(context.Background(), req.Meta, req.Policy, d); err != nil {
		return failClosed(d, err.Error())
	}
	return d
}

func failClosed(d policy.Decision, msg string) policy.Decision {
	d.Effect = policy.Forbid
	d.Errors = append(append([]string(nil), d.Errors...), msg)
	if d.Reasons == nil {
		d.Reasons = []string{}
	}
	if d.PolicyIDs == nil {
		d.PolicyIDs = []string{}
	}
	return d
}
