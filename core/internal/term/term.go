// Package term runs one owner-approved terminal command on this machine (spec 015, sprint 15;
// docs/spec/05-design.md section 2.2 term.run). The Runner's dependencies are fixed here so the api
// server and trellisd wire them once; T195 (docs/spec/05-design.md 2.2, specs/015-ui-flow design decision 7) builds Run.
package term

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"sync"
	"time"

	"github.com/gowebpki/jcs"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/stop"
	"trellis.dev/core/internal/supervisor"
)

const (
	defTimeoutS, maxTimeoutS = 60, 300
	defMaxBytes, maxMaxBytes = 32768, 65536
)

// Params are the term.run parameters (specs/015-ui-flow/tasks.md Contracts).
type Params struct {
	RequestID  string `json:"request_id"`
	Command    string `json:"command"`
	ApprovedBy string `json:"approved_by"`
	Agent      string `json:"agent,omitempty"`
	TimeoutS   int    `json:"timeout_s,omitempty"`
	MaxBytes   int    `json:"max_bytes,omitempty"`
}

// Result is the term.run result; a refusal (forbid, stopped) is a normal result with ExitCode -1.
type Result struct {
	RequestID  string `json:"request_id"`
	ExitCode   int    `json:"exit_code"`
	Output     string `json:"output"`
	Truncated  bool   `json:"truncated"`
	Bytes      int    `json:"bytes"`
	DurationMS int64  `json:"duration_ms"`
	Decision   string `json:"decision"`
	Error      string `json:"error,omitempty"`
}

// agentLister is what Run needs of the accounts manager (proc.Accounts satisfies it); Config.Accounts
// is `any` because proc imports api and api imports term.
type agentLister interface {
	List(ctx context.Context) ([]accounts.Agent, error)
}

// Config holds what Run needs.
type Config struct {
	Policy   *policy.Engine
	Launcher supervisor.ProcessLauncher
	Accounts any // an agentLister
	Stop     *stop.Store
	Ledger   *ledger.Writer
	Redact   func([]byte) []byte
	NodeID   string
	// BuildSpec overrides the platform launch spec (tests); nil uses the sandboxed one.
	BuildSpec func(ag accounts.Agent, command string) (supervisor.Spec, error)
}

// Runner runs terminal commands.
type Runner struct{ cfg Config }

// New builds a Runner.
func New(cfg Config) *Runner { return &Runner{cfg: cfg} }

// capBuf keeps the first max bytes and counts the rest; stdout and stderr share it.
type capBuf struct {
	mu    sync.Mutex
	buf   bytes.Buffer
	max   int
	extra bool
}

func (c *capBuf) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if room := c.max - c.buf.Len(); len(p) <= room {
		c.buf.Write(p)
	} else {
		if room > 0 {
			c.buf.Write(p[:room])
		}
		c.extra = true
	}
	return len(p), nil
}

// Run runs one owner-approved command: stop switch, policy, run, cap, redact, one terminal_result event.
func (r *Runner) Run(ctx context.Context, p Params) (Result, error) {
	if p.RequestID == "" { // the api server consumes request_id as the idempotency key before the handler runs
		var b [8]byte
		_, _ = rand.Read(b[:])
		p.RequestID = "t-" + hex.EncodeToString(b[:])
	}
	res := Result{RequestID: p.RequestID, ExitCode: -1}
	if p.Command == "" || len(p.Command) > 4096 || strings.ContainsRune(p.Command, 0) {
		return res, errs.New(errs.E_BAD_REQUEST, "term.run needs a command of 1..4096 characters without NUL")
	}
	if p.TimeoutS <= 0 {
		p.TimeoutS = defTimeoutS
	}
	if p.MaxBytes <= 0 {
		p.MaxBytes = defMaxBytes
	}
	p.TimeoutS, p.MaxBytes = min(p.TimeoutS, maxTimeoutS), min(p.MaxBytes, maxMaxBytes)
	ag, err := r.agent(ctx, p.Agent)
	if err != nil {
		return res, err
	}
	refuse := func(decision, msg string) (Result, error) {
		res.Decision, res.Error = decision, msg
		return res, r.record(ctx, &res, nil)
	}
	if r.cfg.Stop != nil && r.cfg.Stop.Guard() != nil {
		return refuse("stopped", "the stop switch is set")
	}
	d := policy.Decision{Effect: policy.Permit}
	if r.cfg.Policy != nil {
		d = r.cfg.Policy.Decide(policy.Request{
			Principal: "agent:" + ag.Name, Action: "exec.run",
			Resource: policy.Resource{Path: ag.Workspace, Attrs: map[string]string{"argv": p.Command}},
			Context:  policy.Context{Risk: 3, WorkspaceRoot: ag.Workspace},
		})
	}
	switch {
	case d.IsForbid():
		return refuse("forbid", "policy forbids this command")
	case d.IsAsk():
		if !strings.HasPrefix(p.ApprovedBy, "human:") || len(p.ApprovedBy) == len("human:") {
			return res, errs.New(errs.E_BAD_REQUEST, "approved_by must be a human:<login> principal")
		}
		res.Decision = "ask_approved"
	default:
		res.Decision = "permit"
	}
	build := r.cfg.BuildSpec
	if build == nil {
		build = buildSpec
	}
	spec, err := build(ag, p.Command)
	if err != nil {
		return res, err
	}
	if r.cfg.Launcher == nil {
		return res, errs.New(errs.E_UNAVAILABLE, "term.run has no launcher")
	}
	out := &capBuf{max: p.MaxBytes}
	spec.Stdout, spec.Stderr = out, out
	start := time.Now()
	code, runErr := r.exec(ctx, spec, time.Duration(p.TimeoutS)*time.Second)
	res.DurationMS = time.Since(start).Milliseconds()
	res.ExitCode, res.Truncated = code, out.extra
	raw := out.buf.Bytes()
	if r.cfg.Redact != nil {
		raw = r.cfg.Redact(raw)
	}
	res.Output, res.Bytes = string(raw), len(raw)
	if runErr != nil {
		res.Error = runErr.Error()
	}
	sum := sha256.Sum256(raw)
	return res, r.record(ctx, &res, sum[:])
}

func (r *Runner) agent(ctx context.Context, name string) (accounts.Agent, error) {
	al, ok := r.cfg.Accounts.(agentLister)
	if !ok {
		return accounts.Agent{}, errs.New(errs.E_UNAVAILABLE, "term.run has no accounts on this node")
	}
	list, err := al.List(ctx)
	if err != nil {
		return accounts.Agent{}, err
	}
	for _, a := range list {
		if name == "" || a.Name == name {
			return a, nil
		}
	}
	return accounts.Agent{}, errs.New(errs.E_BAD_REQUEST, "unknown agent for term.run")
}

// exec launches spec and waits for it, killing the process tree at the timeout.
func (r *Runner) exec(ctx context.Context, spec supervisor.Spec, timeout time.Duration) (int, error) {
	l, err := r.cfg.Launcher.Launch(ctx, spec)
	if err != nil {
		return -1, err
	}
	ch, err := r.cfg.Launcher.Watch(l.ID)
	if err != nil {
		_ = r.cfg.Launcher.Signal(l.ID, supervisor.SignalKill)
		return -1, err
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case ev := <-ch:
		return ev.ExitCode, nil
	case <-timer.C:
		_ = r.cfg.Launcher.Signal(l.ID, supervisor.SignalKill)
		<-ch
		return -1, errs.New(errs.E_TIMEOUT, "command timed out")
	case <-ctx.Done():
		_ = r.cfg.Launcher.Signal(l.ID, supervisor.SignalKill)
		<-ch
		return -1, errs.New(errs.E_TIMEOUT, ctx.Err().Error())
	}
}

// record appends the one terminal_result event: no command, no output text.
func (r *Runner) record(ctx context.Context, res *Result, sum []byte) error {
	if r.cfg.Ledger == nil {
		return nil
	}
	if sum == nil {
		s := sha256.Sum256(nil)
		sum = s[:]
	}
	raw, err := json.Marshal(map[string]any{
		"request_id": res.RequestID, "node": r.cfg.NodeID, "exit_code": res.ExitCode,
		"duration_ms": res.DurationMS, "bytes": res.Bytes, "truncated": res.Truncated,
		"output_sha256": hex.EncodeToString(sum), "decision": res.Decision, "error": res.Error,
	})
	if err != nil {
		return err
	}
	canon, err := jcs.Transform(raw)
	if err != nil {
		return err
	}
	_, err = r.cfg.Ledger.Append(ctx, []ledger.Event{{
		Kind: "terminal_result", Principal: "node:" + r.cfg.NodeID,
		Sensitivity: ledger.SensitivityInternal, Payload: canon,
	}})
	return err
}
