package broker

// Policy gate and broker service (architecture K5; spec 005 scenarios 1 to 3; E05-S06, E05-S07, E22-S01).

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/policy"
)

// Wait window defaults for escalate's long poll.
const (
	DefaultWait = 30 * time.Second
	MaxWait     = 120 * time.Second
	// GrantTTL is how long an issued grant stays valid.
	GrantTTL = 5 * time.Minute
)

// Transcript is what the runner reports about one run. Stdout and Stderr are already capped by the runner.
type Transcript struct {
	OSUser   string    `json:"os_user"`
	PID      int       `json:"pid"`
	Exe      string    `json:"exe"`
	ExitCode int       `json:"exit_code"`
	Stdout   []byte    `json:"-"`
	Stderr   []byte    `json:"-"`
	Started  time.Time `json:"started"`
	Finished time.Time `json:"finished"`
}

// Runner runs an approved action as its own copy (see doc.go for the contract; T043 implements it).
type Runner interface {
	Run(ctx context.Context, g Grant, a Action) (Transcript, error)
}

// Decider is the policy engine (*policy.Engine).
type Decider interface {
	Decide(policy.Request) policy.Decision
}

// Config wires a Service.
type Config struct {
	StateDir string // core state (vault) directory; the broker keeps its files in StateDir/broker
	NodeID   string
	Policy   Decider
	Recorder *audit.Recorder
	Blobs    *blob.Store
	Runner   Runner
	Resolver Resolver         // nil: FileResolver{DefaultCommands()}
	Now      func() time.Time // nil: time.Now
	Degraded func() error     // optional; when returning E_DEGRADED, escalations park as orphan and none run
}

// Service is the broker.
type Service struct {
	cfg    Config
	Signer *Signer
	Trust  *TrustStore
	store  *Store
	used   *UsedGrants

	mu      sync.Mutex
	waiters map[string]chan struct{}
	running map[string]bool
}

// New opens (or creates) the node approval key, the request store and the used-grants table. Requests
// left approved by a crash mid-run are marked failed (outcome unknown); pending ones stay parked.
func New(cfg Config) (*Service, error) {
	if cfg.StateDir == "" || cfg.NodeID == "" || cfg.Recorder == nil || cfg.Runner == nil {
		return nil, errs.New(errs.EInternal, "broker: StateDir, NodeID, Recorder and Runner are required")
	}
	if cfg.Resolver == nil {
		cfg.Resolver = FileResolver{Commands: DefaultCommands()}
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	signer, err := LoadOrCreateNodeKey(cfg.StateDir)
	if err != nil {
		return nil, err
	}
	dir := filepath.Join(cfg.StateDir, "broker")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, errs.New(errs.EInternal, fmt.Sprintf("broker: mkdir: %v", err))
	}
	store, err := OpenStore(filepath.Join(dir, "requests.json"))
	if err != nil {
		return nil, err
	}
	used, err := OpenUsedGrants(filepath.Join(dir, "used_grants.json"))
	if err != nil {
		return nil, err
	}
	s := &Service{cfg: cfg, Signer: signer, Trust: NewTrustStore(signer), store: store, used: used,
		waiters: map[string]chan struct{}{}, running: map[string]bool{}}
	for _, r := range store.List(StateApproved) {
		res := &Result{ExitCode: -1, Error: "core restarted during the run; outcome unknown"}
		if fr, err := store.Finish(r.ID, StateFailed, r.GrantID, res, cfg.Now()); err == nil {
			_ = s.recordEscalation(context.Background(), s.metaFor(fr, "core"), fr)
		}
	}
	return s, nil
}

// EscalateParams are the escalate parameters (design 2.2 plus provenance, session_id and wait_ms).
type EscalateParams struct {
	Op            Op              `json:"op"`
	Args          json.RawMessage `json:"args"`
	Cwd           string          `json:"cwd,omitempty"`
	Justification string          `json:"justification"`
	Provenance    []Provenance    `json:"provenance,omitempty"`
	TTLS          int             `json:"ttl_s,omitempty"`
	SessionID     string          `json:"session_id,omitempty"`
	WaitMS        *int            `json:"wait_ms,omitempty"`
}

// Ticket is the result of escalate and escalation.status.
type Ticket struct {
	EscalationID string  `json:"escalation_id"`
	RequestID    string  `json:"request_id"`
	State        string  `json:"state"`
	Op           Op      `json:"op"`
	Digest       string  `json:"digest"`
	Reason       string  `json:"reason,omitempty"`
	ExpiresAt    string  `json:"expires_at,omitempty"`
	GrantID      string  `json:"grant_id,omitempty"`
	Result       *Result `json:"result,omitempty"`
}

func ticketOf(r Request) Ticket {
	t := Ticket{EscalationID: r.ID, RequestID: r.ID, State: r.State, Op: r.Op, Digest: r.Digest, Reason: r.Reason,
		GrantID: r.GrantID, Result: r.Result}
	if r.State == StatePending {
		t.ExpiresAt = r.Expires.UTC().Format(time.RFC3339)
	}
	return t
}

func agentOf(principal string) string {
	id, _ := strings.CutPrefix(principal, "agent:")
	return id
}

func (s *Service) metaFor(r Request, actor string) audit.Meta {
	return audit.Meta{Actor: actor, AgentID: r.Agent, SessionID: r.Session, Action: r.Action()}
}

func (s *Service) recordEscalation(ctx context.Context, m audit.Meta, r Request) error {
	_, err := s.cfg.Recorder.Escalation(ctx, m, audit.Escalation{EscalationID: r.ID, Op: string(r.Op), Digest: r.Digest,
		Justification: r.Justification, State: r.State})
	return err
}

func (s *Service) approvalPayload(r Request) audit.Approval {
	a := audit.Approval{RequestID: r.ID, Digest: r.Digest, Risk: r.Risk, Approver: r.Approver, Reason: r.Reason}
	if !r.Expires.IsZero() && r.State == StatePending {
		a.ExpiresAt = r.Expires.UTC().Format(time.RFC3339)
	}
	return a
}

func unavailable(err error) error {
	return errs.New(errs.EUnavailable, "broker: ledger record failed: "+err.Error())
}

// untrustedOnly reports whether provenance is non-empty and every entry is untrusted (E10-S06).
func untrustedOnly(p []Provenance) bool {
	if len(p) == 0 {
		return false
	}
	for _, e := range p {
		if e.Trust != "untrusted" {
			return false
		}
	}
	return true
}

// Escalate validates and digests the request, refuses untrusted-only provenance, asks policy and then
// runs now (permit), refuses (forbid, E_POLICY_FORBID) or parks the request and waits up to wait_ms for a
// decision (ask). exec.raw always asks.
func (s *Service) Escalate(ctx context.Context, principal string, p EscalateParams) (Ticket, error) {
	appAct := p.Op == OpAppAct // approval-only (spec 008 decision 8): aux may raise it, nothing runs it
	if !(appAct && principal == "aux") && (!strings.HasPrefix(principal, "agent:") || agentOf(principal) == "") {
		return Ticket{}, errs.New(errs.EForbidden, "broker: only an agent principal may escalate")
	}
	typed, err := ParseArgs(p.Op, p.Args)
	if err != nil {
		return Ticket{}, err
	}
	if err := CheckCwd(p.Cwd); err != nil {
		return Ticket{}, err
	}
	if len(p.Justification) > MaxJustBytes || hasCtl(strings.NewReplacer("\n", "", "\t", "").Replace(p.Justification)) {
		return Ticket{}, bad("justification must be at most %d bytes without control characters", MaxJustBytes)
	}
	if len(p.Provenance) > MaxProvenance {
		return Ticket{}, bad("at most %d provenance entries", MaxProvenance)
	}
	for _, e := range p.Provenance {
		if e.ID == "" || (e.Trust != "trusted" && e.Trust != "untrusted") {
			return Ticket{}, bad(`provenance entries need an id and trust "trusted" or "untrusted"`)
		}
	}
	ttl, err := TTL(p.TTLS)
	if appAct {
		if p.TTLS != 0 && time.Duration(p.TTLS)*time.Second != appActTTL {
			return Ticket{}, bad("app.act ttl_s is fixed at %v", appActTTL)
		}
		ttl, err = appActTTL, nil
	}
	if err != nil {
		return Ticket{}, err
	}
	wait := DefaultWait
	if p.WaitMS != nil {
		if *p.WaitMS < 0 || time.Duration(*p.WaitMS)*time.Millisecond > MaxWait {
			return Ticket{}, bad("wait_ms must be between 0 and %d", MaxWait.Milliseconds())
		}
		wait = time.Duration(*p.WaitMS) * time.Millisecond
	}
	canon, _ := json.Marshal(typed)
	bin, sha, err := "builtin:"+string(p.Op), "", error(nil)
	if !appAct {
		bin, sha, err = s.cfg.Resolver.Resolve(p.Op, typed)
	}
	if err != nil {
		return Ticket{}, err
	}
	now := s.cfg.Now()
	_, riskN := p.Op.Risk()
	_ = riskN
	risk, _ := p.Op.Risk()
	r := Request{ID: envelope.NewULID(), Op: p.Op, Args: canon, Cwd: p.Cwd, Binary: bin, BinarySHA256: sha, Risk: risk,
		Justification: p.Justification, Provenance: p.Provenance, Principal: principal, Agent: agentOf(principal),
		Session: p.SessionID, Created: now, Expires: now.Add(ttl)}
	if r.Digest, err = r.Action().Digest(); err != nil {
		return Ticket{}, err
	}
	meta := s.metaFor(r, principal)

	if untrustedOnly(p.Provenance) {
		r.State, r.Reason, r.DecidedAt = StateRefused, "justification comes only from untrusted sources", &now
		if err := s.store.Put(r, now); err != nil {
			return Ticket{}, err
		}
		if err := s.recordEscalation(ctx, meta, r); err != nil {
			return Ticket{}, unavailable(err)
		}
		return Ticket{}, errs.New(errs.EForbidden, "broker: "+r.Reason+"; request "+r.ID+" not parked")
	}

	preq := policyReq(principal, p.Op, typed, bin)
	d := s.decidePolicy(preq)
	if _, _, err := s.cfg.Recorder.RecordDecision(ctx, meta, preq, d); err != nil {
		return Ticket{}, unavailable(err)
	}

	orphaned := s.isOrphaned()
	switch {
	case d.Effect == policy.Forbid:
		reason := strings.Join(append(append([]string{}, d.Reasons...), d.Errors...), "; ")
		if reason == "" {
			reason = "forbidden by policy " + strings.Join(d.PolicyIDs, ",")
		}
		r.State, r.Reason, r.DecidedAt = StateDenied, reason, &now
		if err := s.store.Put(r, now); err != nil {
			return Ticket{}, err
		}
		if err := s.recordEscalation(ctx, meta, r); err != nil {
			return Ticket{}, unavailable(err)
		}
		return Ticket{}, errs.New(errs.EPolicyForbid, "broker: "+reason)
	case d.Effect == policy.Permit && p.Op != OpExecRaw && !orphaned && !modeConfirm(typed):
		r.State, r.Approver, r.Reason = StateApproved, "policy:"+d.BundleVersion, "permitted by policy"
		if err := s.store.Put(r, now); err != nil {
			return Ticket{}, err
		}
		if err := s.recordEscalation(ctx, meta, r); err != nil {
			return Ticket{}, unavailable(err)
		}
		if appAct {
			return ticketOf(r), nil
		}
		g, err := s.issue(r)
		if err != nil {
			return Ticket{}, err
		}
		out, err := s.execute(ctx, r, g)
		if err != nil {
			return Ticket{}, err
		}
		return ticketOf(out), nil
	}

	if orphaned {
		r.Reason = "orphan"
	}
	if err := s.store.Park(r); err != nil {
		return Ticket{}, err
	}
	r.State = StatePending
	if err := s.recordEscalation(ctx, meta, r); err != nil {
		return Ticket{}, unavailable(err)
	}
	if _, err := s.cfg.Recorder.ApprovalRequested(ctx, meta, s.approvalPayload(r)); err != nil {
		return Ticket{}, unavailable(err)
	}
	return s.wait(ctx, r.ID, wait)
}

func (s *Service) waiter(id string) chan struct{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	ch, ok := s.waiters[id]
	if !ok {
		ch = make(chan struct{})
		s.waiters[id] = ch
	}
	return ch
}

func (s *Service) notify(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if ch, ok := s.waiters[id]; ok {
		close(ch)
		delete(s.waiters, id)
	}
}

// wait blocks until request id is terminal, d passes or ctx ends, then returns its ticket.
func (s *Service) wait(ctx context.Context, id string, d time.Duration) (Ticket, error) {
	ch := s.waiter(id)
	if r, ok := s.store.Get(id); ok && !Terminal(r.State) && d > 0 {
		t := time.NewTimer(d)
		select {
		case <-ch:
		case <-t.C:
		case <-ctx.Done():
		}
		t.Stop()
	}
	r, ok := s.store.Get(id)
	if !ok {
		return Ticket{}, errs.New(errs.ENotFound, "broker: no request "+id)
	}
	return ticketOf(r), nil
}

// Status returns the ticket of request id. An agent sees only its own requests. waitMS > 0 long-polls.
func (s *Service) Status(ctx context.Context, principal, id string, wait time.Duration) (Ticket, error) {
	if _, err := s.ExpireDue(ctx); err != nil {
		return Ticket{}, err
	}
	r, ok := s.store.Get(id)
	if !ok || (strings.HasPrefix(principal, "agent:") && r.Principal != principal) {
		return Ticket{}, errs.New(errs.ENotFound, "broker: no request "+id)
	}
	return s.wait(ctx, id, wait)
}

// View is a request as shown to the owner. Justification and provenance came from the agent and are
// untrusted text: JustificationMarked wraps the quoted justification in an untrusted marker (E10-S06).
type View struct {
	Request
	JustificationMarked string   `json:"justification_marked"`
	Untrusted           []string `json:"untrusted_fields"`
}

func viewOf(r Request) View {
	return View{Request: r, JustificationMarked: "<<untrusted " + strconv.Quote(r.Justification) + ">>",
		Untrusted: []string{"justification", "provenance"}}
}

// List returns requests for the approval view (state "" = all), oldest first.
func (s *Service) List(ctx context.Context, state string) ([]View, error) {
	if _, err := s.ExpireDue(ctx); err != nil {
		return nil, err
	}
	rs := s.store.List(state)
	out := make([]View, 0, len(rs))
	for _, r := range rs {
		out = append(out, viewOf(r))
	}
	return out, nil
}

// Show returns one request for the approval view.
func (s *Service) Show(ctx context.Context, id string) (View, error) {
	if _, err := s.ExpireDue(ctx); err != nil {
		return View{}, err
	}
	r, ok := s.store.Get(id)
	if !ok {
		return View{}, errs.New(errs.ENotFound, "broker: no request "+id)
	}
	return viewOf(r), nil
}

// Decide applies the owner's decision. approver is the owner principal from peer credentials. Approve
// signs a grant with the node approval key and runs the action; deny returns reason to the agent. A second
// decision is E_CONFLICT; a decision after the TTL is E_EXPIRED and records approval_expired.
func (s *Service) Decide(ctx context.Context, approver, id string, approve bool, reason string) (Ticket, error) {
	if strings.HasPrefix(approver, "agent:") || approver == "" {
		return Ticket{}, errs.New(errs.EForbidden, "broker: an agent cannot decide approvals")
	}
	if approve && s.isOrphaned() {
		return Ticket{}, s.cfg.Degraded()
	}
	if reason == "" {
		reason = map[bool]string{true: "approved", false: "denied"}[approve]
	}
	r, err := s.store.Decide(id, approve, approver, reason, s.cfg.Now())
	if err != nil {
		if e := (*errs.Error)(nil); errors.As(err, &e) && e.Code == errs.EExpired {
			if rerr := s.recordExpired(ctx, r); rerr != nil {
				return Ticket{}, unavailable(rerr)
			}
		}
		return Ticket{}, err
	}
	meta := s.metaFor(r, approver)
	if _, err := s.cfg.Recorder.ApprovalDecided(ctx, meta, s.approvalPayload(r)); err != nil {
		return Ticket{}, unavailable(err)
	}
	if err := s.recordEscalation(ctx, meta, r); err != nil {
		return Ticket{}, unavailable(err)
	}
	if !approve || r.Op == OpAppAct {
		s.notify(r.ID)
		return ticketOf(r), nil
	}
	g, err := s.issue(r)
	if err != nil {
		return Ticket{}, err
	}
	out, err := s.execute(context.WithoutCancel(ctx), r, g)
	if err != nil {
		return Ticket{}, err
	}
	return ticketOf(out), nil
}

func (s *Service) recordExpired(ctx context.Context, r Request) error {
	m := s.metaFor(r, "core")
	if _, err := s.cfg.Recorder.ApprovalExpired(ctx, m, s.approvalPayload(r)); err != nil {
		return err
	}
	err := s.recordEscalation(ctx, m, r)
	s.notify(r.ID)
	return err
}

// ExpireDue expires every parked request past its TTL, recording approval_expired and escalation expired.
func (s *Service) ExpireDue(ctx context.Context) ([]Request, error) {
	ex, err := s.store.Expire(s.cfg.Now())
	if err != nil {
		return nil, err
	}
	for _, r := range ex {
		if err := s.recordExpired(ctx, r); err != nil {
			return ex, unavailable(err)
		}
	}
	s.resumeOrphaned(ctx)
	return ex, nil
}

func policyReq(principal string, op Op, typed any, bin string) policy.Request {
	path, attrs := targetOf(op, typed, bin)
	_, riskN := op.Risk()
	if principal == "aux" {
		principal = "agent:aux" // aux raises app.act on behalf of the pane; Cedar has no aux entity
	}
	return policy.Request{Principal: principal, Action: string(op),
		Resource: policy.Resource{Type: "escalation", ID: string(op), Path: path, Attrs: attrs},
		Context:  policy.Context{Risk: riskN}}
}

func (s *Service) isOrphaned() bool {
	var e *errs.Error
	return s.cfg.Degraded != nil && errors.As(s.cfg.Degraded(), &e) && e.Code == errs.EDegraded
}

func (s *Service) decidePolicy(preq policy.Request) policy.Decision {
	if s.cfg.Policy == nil {
		return policy.Decision{Effect: policy.Ask, Reasons: []string{}, PolicyIDs: []string{}}
	}
	if nb, ok := s.cfg.Policy.(interface{ NoBundle() bool }); ok && nb.NoBundle() {
		preq.Action = "os.escalate"
	}
	return s.cfg.Policy.Decide(preq)
}

func (s *Service) resumeOrphaned(ctx context.Context) {
	if s.isOrphaned() || s.cfg.Policy == nil {
		return
	}
	for _, r := range s.store.List(StatePending) {
		if r.Reason != "orphan" || r.Op == OpExecRaw {
			continue
		}
		typed, err := ParseArgs(r.Op, r.Args)
		if err != nil {
			continue
		}
		d := s.decidePolicy(policyReq(r.Principal, r.Op, typed, r.Binary))
		if d.Effect != policy.Permit {
			continue
		}
		dr, err := s.store.Decide(r.ID, true, "policy:"+d.BundleVersion, "permitted by policy", s.cfg.Now())
		if err != nil {
			continue
		}
		meta := s.metaFor(dr, "core")
		if _, err := s.cfg.Recorder.ApprovalDecided(ctx, meta, s.approvalPayload(dr)); err != nil {
			continue
		}
		if err := s.recordEscalation(ctx, meta, dr); err != nil {
			continue
		}
		if dr.Op == OpAppAct {
			s.notify(dr.ID)
		} else if g, err := s.issue(dr); err == nil {
			_, _ = s.execute(context.WithoutCancel(ctx), dr, g)
		}
	}
}

// Run expires parked requests every interval until ctx ends.
func (s *Service) Run(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = time.Second
	}
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			_, _ = s.ExpireDue(ctx)
		}
	}
}

// issue signs a single-use grant for r with the node approval key.
func (s *Service) issue(r Request) (Grant, error) {
	exp := s.cfg.Now().Add(GrantTTL)
	return s.Signer.Sign(Grant{GrantID: envelope.NewULID(), RequestID: r.ID, ActionDigest: r.Digest,
		NodeID: s.cfg.NodeID, Expires: exp.UTC().Format(time.RFC3339Nano), SingleUse: true, Approver: r.Approver})
}

// ApplyGrant runs the request a grant names, after full verification (M2: a grant signed by another
// trusted approver key; tests: replay, altered and expired grants). Nothing runs unless every check passes.
func (s *Service) ApplyGrant(ctx context.Context, g Grant) (Ticket, error) {
	if s.isOrphaned() {
		return Ticket{}, s.cfg.Degraded()
	}
	r, ok := s.store.Get(g.RequestID)
	if !ok {
		return Ticket{}, errs.New(errs.ENotFound, "broker: no request "+g.RequestID)
	}
	if s.used.Used(g.GrantID) {
		return Ticket{}, errs.New(errs.EConflict, "broker: grant "+g.GrantID+" was already used")
	}
	if err := s.Trust.Verify(g, s.cfg.NodeID, r.Digest, s.cfg.Now()); err != nil {
		return Ticket{}, err
	}
	if r.State == StatePending {
		dr, err := s.store.Decide(r.ID, true, g.Approver, "approved by grant "+g.GrantID, s.cfg.Now())
		if err != nil {
			return Ticket{}, err
		}
		meta := s.metaFor(dr, g.Approver)
		if _, err := s.cfg.Recorder.ApprovalDecided(ctx, meta, s.approvalPayload(dr)); err != nil {
			return Ticket{}, unavailable(err)
		}
		if err := s.recordEscalation(ctx, meta, dr); err != nil {
			return Ticket{}, unavailable(err)
		}
		r = dr
	}
	out, err := s.execute(ctx, r, g)
	if err != nil {
		return Ticket{}, err
	}
	return ticketOf(out), nil
}

// execute verifies g for r, re-resolves the binary, durably consumes g, runs the action, stores the
// transcript and records grant_used and the final escalation state.
func (s *Service) execute(ctx context.Context, r Request, g Grant) (Request, error) {
	if s.isOrphaned() {
		return Request{}, s.cfg.Degraded()
	}
	if r.State != StateApproved {
		return Request{}, errs.New(errs.EConflict, "broker: request "+r.ID+" is "+r.State+", not approved")
	}
	if g.RequestID != r.ID {
		return Request{}, errs.New(errs.EForbidden, "broker: grant is for another request")
	}
	now := s.cfg.Now()
	if err := s.Trust.Verify(g, s.cfg.NodeID, r.Digest, now); err != nil {
		return Request{}, err
	}
	s.mu.Lock()
	if s.running[r.ID] {
		s.mu.Unlock()
		return Request{}, errs.New(errs.EConflict, "broker: request "+r.ID+" is already running")
	}
	s.running[r.ID] = true
	s.mu.Unlock()
	defer func() { s.mu.Lock(); delete(s.running, r.ID); s.mu.Unlock() }()

	act := r.Action()
	finish := func(state string, res *Result) (Request, error) {
		out, err := s.store.Finish(r.ID, state, g.GrantID, res, s.cfg.Now())
		if err != nil {
			return Request{}, err
		}
		rerr := s.recordEscalation(ctx, s.metaFor(out, "core"), out)
		s.notify(r.ID)
		if rerr != nil {
			return out, unavailable(rerr)
		}
		return out, nil
	}
	// Re-resolve: the binary must be the one the digest (and so the approval) covered.
	typed, err := ParseArgs(r.Op, r.Args)
	if err != nil {
		return finish(StateFailed, &Result{ExitCode: -1, Error: err.Error()})
	}
	bin, sha, err := s.cfg.Resolver.Resolve(r.Op, typed)
	if err == nil && (bin != r.Binary || sha != r.BinarySHA256) {
		err = errs.New(errs.EConflict, "broker: binary changed since the request was made")
	}
	if err != nil {
		return finish(StateFailed, &Result{ExitCode: -1, Error: err.Error()})
	}
	if err := s.used.Consume(g, now); err != nil {
		return Request{}, err
	}
	tr, runErr := s.cfg.Runner.Run(ctx, g, act)
	res := &Result{ExitCode: tr.ExitCode}
	if runErr != nil {
		res.Error = runErr.Error()
		if res.ExitCode == 0 {
			res.ExitCode = -1
		}
	}
	res.StdoutRef = s.putBlob(tr.Stdout)
	res.StderrRef = s.putBlob(tr.Stderr)
	tj, _ := json.Marshal(struct {
		GrantID   string `json:"grant_id"`
		RequestID string `json:"request_id"`
		Digest    string `json:"digest"`
		Action    Action `json:"action"`
		Transcript
		StdoutRef string `json:"stdout_ref,omitempty"`
		StderrRef string `json:"stderr_ref,omitempty"`
		Error     string `json:"error,omitempty"`
	}{g.GrantID, r.ID, r.Digest, act, tr, res.StdoutRef, res.StderrRef, res.Error})
	res.TranscriptRef = s.putBlob(tj)

	m := s.metaFor(r, "core")
	m.GrantID, m.OSUser, m.PID, m.Exe = g.GrantID, tr.OSUser, tr.PID, tr.Exe
	if _, err := s.cfg.Recorder.GrantUsed(ctx, m, audit.GrantUsed{GrantID: g.GrantID, Digest: r.Digest, OSUser: tr.OSUser,
		PID: tr.PID, Exe: tr.Exe, ExitCode: res.ExitCode, TranscriptRef: res.TranscriptRef}); err != nil {
		_, _ = finish(StateFailed, res)
		return Request{}, unavailable(err)
	}
	state := StateDone
	if runErr != nil || res.ExitCode != 0 {
		state = StateFailed
	}
	return finish(state, res)
}

func (s *Service) putBlob(b []byte) string {
	if s.cfg.Blobs == nil || b == nil {
		return ""
	}
	h, err := s.cfg.Blobs.Put(bytes.NewReader(b))
	if err != nil {
		return ""
	}
	return h.String()
}
