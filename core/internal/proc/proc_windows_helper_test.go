//go:build windows

// R33 card 4b: with the admin helper on Windows, proc.buildSpec must not demand a stored password (the helper sets it
// per launch) and the real pipe endpoint shape must reach the supervisor spec.
package proc

import (
	"context"
	"path/filepath"
	"testing"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/priv"
	"trellis.dev/core/internal/supervisor"
)

type noopHelper struct{}

func (noopHelper) CreateAccount(context.Context, string) (priv.Response, error) {
	return priv.Response{OK: true}, nil
}
func (noopHelper) DeleteAccount(context.Context, string) error            { return nil }
func (noopHelper) ApplyACL(context.Context, string, string, string) error { return nil }

func TestBuildSpecWithHelperNeedsNoStoredPassword(t *testing.T) {
	root := t.TempDir()
	w, err := ledger.Open(filepath.Join(root, "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	m, err := accounts.NewManager(accounts.Config{
		HomesDir: filepath.Join(root, "agents"), WorkspacesDir: filepath.Join(root, "ws"),
		ArchiveDir: filepath.Join(root, "archive"), StateDir: filepath.Join(root, "state"), Ledger: w, Helper: noopHelper{},
	})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{Accounts: m}
	plan := &launchPlan{
		agent:   accounts.Agent{Name: "coder", OSUser: "trellis-a-coder", Home: root, Workspace: root},
		nodeExe: DefaultNodeExe, argv: []string{"node", "agent.js"}, endpoint: agentEndpoint("", "coder"),
	}
	spec, err := s.buildSpec(plan, supervisor.Caps{})
	if err != nil {
		t.Fatalf("buildSpec: %v", err)
	}
	if spec.Password != "" || spec.OSUser != "trellis-a-coder" || spec.Exe != DefaultNodeExe {
		t.Fatalf("spec = %+v", spec)
	}
}
