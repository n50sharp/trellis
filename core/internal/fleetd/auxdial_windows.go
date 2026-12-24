//go:build windows

package fleetd

import (
	"context"
	"net"
	"strings"

	winio "github.com/tailscale/go-winio"
)

// dialAux connects to the overlord aux canvas server. On Windows aux listens on a named pipe
// (\\.\pipe\trellis-canvas, auxiliary/packages/canvas/src/server/config.ts), which a "unix" dial cannot reach.
func dialAux(ctx context.Context, sock string) (net.Conn, error) {
	if isPipePath(sock) {
		return winio.DialPipeContext(ctx, sock)
	}
	var d net.Dialer
	return d.DialContext(ctx, "unix", sock)
}

func isPipePath(p string) bool {
	l := strings.ToLower(strings.ReplaceAll(p, "/", `\`))
	return strings.HasPrefix(l, `\\.\pipe\`) || strings.HasPrefix(l, `\\?\pipe\`)
}
