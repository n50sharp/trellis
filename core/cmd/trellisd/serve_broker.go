// Broker and budget wiring for `trellisd serve` (T043; architecture K5, K6; specs/005-m1-agent-works-unattended
// plan decisions 2 to 4 and 6; stories E05-S06, E05-S07, E20-S05). The broker keeps its files in
// <state-dir>/broker and the node approval key in the vault directory (<state-dir>/approval.key); approved
// actions run in the `trellisd helper` child. The budget reads [budget] from the core config file and
// persists budget.set overrides to <state-dir>/budget.json; the egress proxy refuses model calls when stopped.
package main

import (
	"context"
	"path/filepath"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/broker"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/egress"
	"trellis.dev/core/internal/ledger"
)

// brokerSetup is what serveBroker needs; Runner nil = the helper child of this executable.
type brokerSetup struct {
	StateDir  string
	NodeID    string
	Policy    broker.Decider
	DenyRoots []string // agent homes and workspaces: fs.write_outside never writes there
	Runner    broker.Runner
	Degraded  func() error
}

// serveBroker constructs the broker, registers escalate, escalation.status and approvals.* on srv and
// starts the expiry loop. On failure the core still serves and the methods are absent.
func serveBroker(ctx context.Context, srv *api.Server, w *ledger.Writer, cfg brokerSetup) (*broker.Service, error) {
	rec, err := audit.NewRecorder(w)
	if err != nil {
		return nil, err
	}
	helper, isHelper := cfg.Runner.(*broker.HelperRunner)
	if cfg.Runner == nil {
		helper = &broker.HelperRunner{StateDir: cfg.StateDir, NodeID: cfg.NodeID, DenyRoots: cfg.DenyRoots}
		cfg.Runner, isHelper = helper, true
	}
	b, err := broker.New(broker.Config{StateDir: cfg.StateDir, NodeID: cfg.NodeID, Policy: cfg.Policy, Recorder: rec,
		Blobs: srv.Blobs, Runner: cfg.Runner, Degraded: cfg.Degraded})
	if err != nil {
		return nil, err
	}
	if isHelper {
		if err := helper.PublishTrust(b.Trust); err != nil {
			return nil, err
		}
	}
	srv.RegisterBroker(b)
	go b.Run(ctx, time.Second)
	return b, nil
}

// serveBudget opens the budget from the core config file and gates model egress with it.
func serveBudget(srv *api.Server, w *ledger.Writer, configPath, stateDir string) (*budget.Budget, error) {
	cfg, err := budget.LoadConfig(configPath)
	if err != nil {
		return nil, err
	}
	b, err := budget.Open(w, budget.Options{Config: cfg, OverridesPath: filepath.Join(stateDir, "budget.json")})
	if err != nil {
		return nil, err
	}
	srv.Budget = b
	if h, ok := srv.HTTP.(*egress.Handler); ok {
		h.Budget = b
	}
	return b, nil
}
