//go:build !linux

package release

import (
	"context"

	"trellis.dev/core/internal/ledger"
)

// MoveAgentFolders does nothing here: on Windows the installer moves the folders.
func MoveAgentFolders(context.Context, string, *ledger.Writer, func(string, ...any)) {}

// StartAgentPart does nothing here: systemd is on Linux only.
func StartAgentPart(context.Context, string, func(string, ...any)) {}
