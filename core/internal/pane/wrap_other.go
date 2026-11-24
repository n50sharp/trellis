//go:build !linux && !windows

package pane

import (
	"io"
	"os"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/sandbox"
	"trellis.dev/core/internal/supervisor"
)

// WrapLaunch is unavailable on unsupported OS hosts (Linux and Windows are supported).
func WrapLaunch(sandbox.Mechanism, string, accounts.Agent, supervisor.Caps,
	[]string, string, []string, *os.File, *os.File, io.Writer, io.Writer) (supervisor.Spec, []*os.File, error) {
	return supervisor.Spec{}, nil, errs.New(errs.E_UNAVAILABLE, "pane: Linux or Windows only")
}
