//go:build windows

package api

import (
	"context"
	"net"

	winio "github.com/tailscale/go-winio"
)

// DefaultWindowsPaneSocket is the aux-node pane controller pipe on Windows (auxiliary/packages/aux-node/src/panes.ts
// DEFAULT_WINDOWS_PANE_PIPE); a unix path cannot be dialled there, so agent pane tools never reached it.
const DefaultWindowsPaneSocket = `\\.\pipe\trellis-aux-pane`

func platformPaneSocket() string { return DefaultWindowsPaneSocket }

// dialPanePipe connects to the aux pane controller named pipe.
func dialPanePipe(ctx context.Context, path string) (net.Conn, error) {
	return winio.DialPipeContext(ctx, path)
}
