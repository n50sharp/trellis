//go:build windows

// Windows stub for package accounts; Windows user/ACL provisioning is implemented in T013
// (docs/spec/01-prd.md E05-S03, docs/spec/03-architecture.md section 3.4).
package accounts

import (
	"context"

	"trellis.dev/core/internal/errs"
)

const (
	defaultHomesDir      = `C:\ProgramData\Trellis\agents`
	defaultWorkspacesDir = `C:\ProgramData\Trellis\ws`
	defaultArchiveDir    = `C:\ProgramData\Trellis\archive`
)

func (m *Manager) createOS(_ context.Context, _ string) (Agent, error) {
	return Agent{}, errs.New(errs.EUnavailable, "accounts: windows account management is not implemented on this build")
}

func (m *Manager) listOS(_ context.Context) ([]Agent, error) {
	return nil, errs.New(errs.EUnavailable, "accounts: windows account management is not implemented on this build")
}

func (m *Manager) removeOS(_ context.Context, _ string, _ bool) (Agent, string, error) {
	return Agent{}, "", errs.New(errs.EUnavailable, "accounts: windows account management is not implemented on this build")
}
