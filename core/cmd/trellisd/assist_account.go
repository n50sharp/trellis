// D12 (v0.10.4, card t_90fcca31): Agent Chat runs on its own agent "overlord-assist", not on the planner.
// When the planner account "overlord" exists on this node (it is the overlord) and "overlord-assist" does not,
// core creates the second account at serve start, the way the first one was made (accounts.Manager.Create).
// Best effort: a failure is logged and the aux side falls back to the planner as a last resort (D4).
package main

import (
	"context"
	"fmt"
	"io"

	"trellis.dev/core/internal/accounts"
)

const (
	plannerAccount = "overlord"
	assistAccount  = "overlord-assist"
)

type accountEnsurer interface {
	List(ctx context.Context) ([]accounts.Agent, error)
	Create(ctx context.Context, name string) (accounts.Agent, error)
}

// ensureAssistAccount reports whether it created the account.
func ensureAssistAccount(ctx context.Context, mgr accountEnsurer, stderr io.Writer) bool {
	list, err := mgr.List(ctx)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: %s account check: %v\n", assistAccount, err)
		return false
	}
	havePlanner := false
	for _, a := range list {
		if a.Name == assistAccount {
			return false
		}
		if a.Name == plannerAccount {
			havePlanner = true
		}
	}
	if !havePlanner {
		return false
	}
	if _, err := mgr.Create(ctx, assistAccount); err != nil {
		fmt.Fprintf(stderr, "trellisd serve: create agent %s: %v (Agent Chat falls back to %s)\n", assistAccount, err, plannerAccount)
		return false
	}
	fmt.Fprintf(stderr, "trellisd serve: created agent %s for Agent Chat\n", assistAccount)
	return true
}
