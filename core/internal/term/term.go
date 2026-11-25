// Package term runs one owner-approved terminal command on this machine (spec 015, sprint 15;
// docs/spec/05-design.md section 2.2 term.run). The Runner's dependencies are fixed here so the api
// server and trellisd wire them once; T195 fills Run.
package term

import (
	"context"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/stop"
	"trellis.dev/core/internal/supervisor"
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

// Config holds what T195 needs to run a command.
type Config struct {
	Policy   *policy.Engine
	Launcher *supervisor.Launcher
	Accounts any // the accounts manager (an interface T195 defines)
	Stop     *stop.Store
	Ledger   *ledger.Writer
	Redact   func([]byte) []byte
	NodeID   string
}

// Runner runs terminal commands.
type Runner struct{ cfg Config }

// New builds a Runner.
func New(cfg Config) *Runner { return &Runner{cfg: cfg} }

// Run runs one approved command. STUB(T195): answers E_UNAVAILABLE until T195 builds it.
func (r *Runner) Run(_ context.Context, _ Params) (Result, error) {
	return Result{}, errs.New(errs.E_UNAVAILABLE, "term.run not built")
}
