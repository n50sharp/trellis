//go:build windows

package term

import (
	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/supervisor"
)

// buildSpec: a one-shot command as the agent account on Windows needs the agent launcher's logon
// credential path, which is not built for terminals yet (spec 015 owner question 4).
func buildSpec(accounts.Agent, string) (supervisor.Spec, error) {
	return supervisor.Spec{}, errs.New(errs.E_UNAVAILABLE, "terminal on Windows needs the agent launcher")
}
