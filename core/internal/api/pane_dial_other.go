//go:build !windows

package api

import (
	"context"
	"fmt"
	"net"
)

func platformPaneSocket() string { return DefaultPaneSocket }

// dialPanePipe: a named pipe path off Windows has no meaning; Server.PaneDial may replace the dial.
func dialPanePipe(_ context.Context, path string) (net.Conn, error) {
	return nil, fmt.Errorf("named pipe %s only exists on Windows", path)
}
