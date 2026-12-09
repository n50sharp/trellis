// D12 (v0.10.4, card t_90fcca31): Agent Chat runs on its own agent "overlord-assist", not on the planner.
// When the planner account "overlord" exists on this node (it is the overlord) and "overlord-assist" does not,
// core creates the second account at serve start, the way the first one was made (accounts.Manager.Create).
// Best effort: a failure is logged and the aux side falls back to the planner as a last resort (D4).
// v1.1.0 C18 (docs/78-v110-design.md 6.2; gap left by C17): every node that has an agent (overlord AND minion) also gets
// the OS account "background", the background helper agent's own account; without it proc.launch answers "agent
// background does not exist" and no background job ever runs.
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
	planAccount    = "overlord-plan"
	// backgroundAccount is the background helper agent (aux-node background_gate.ts BACKGROUND_AGENT).
	backgroundAccount = "background"
)

type accountEnsurer interface {
	List(ctx context.Context) ([]accounts.Agent, error)
	Create(ctx context.Context, name string) (accounts.Agent, error)
}

// ensureAssistAccount ensures the overlord's helper accounts (overlord-assist and overlord-plan)
// exist whenever the overlord account exists, and the "background" account on every node that has
// any other agent (overlord or minion), returning whether any account was created.
func ensureAssistAccount(ctx context.Context, mgr accountEnsurer, stderr io.Writer) bool {
	list, err := mgr.List(ctx)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: %s account check: %v\n", assistAccount, err)
		return false
	}
	have := make(map[string]bool, len(list))
	for _, a := range list {
		have[a.Name] = true
	}
	var want []string
	if have[plannerAccount] {
		want = append(want, assistAccount, planAccount)
	}
	if !have[backgroundAccount] && len(list) > 0 {
		want = append(want, backgroundAccount)
	}
	createdAny := false
	for _, name := range want {
		if have[name] {
			continue
		}
		if _, err := mgr.Create(ctx, name); err != nil {
			fmt.Fprintf(stderr, "trellisd serve: create agent %s: %v\n", name, err)
			continue
		}
		fmt.Fprintf(stderr, "trellisd serve: created agent %s\n", name)
		createdAny = true
	}
	return createdAny
}
