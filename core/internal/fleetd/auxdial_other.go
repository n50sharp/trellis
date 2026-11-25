//go:build !windows

package fleetd

import (
	"context"
	"net"
)

// dialAux connects to the overlord aux canvas server on its AF_UNIX socket.
func dialAux(ctx context.Context, sock string) (net.Conn, error) {
	var d net.Dialer
	return d.DialContext(ctx, "unix", sock)
}
