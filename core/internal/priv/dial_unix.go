//go:build !windows

package priv

import (
	"context"
	"io"
	"net"
)

// UnixDialer connects to the helper socket at path.
func UnixDialer(path string) Dialer {
	return func(ctx context.Context) (io.ReadWriteCloser, error) {
		var d net.Dialer
		return d.DialContext(ctx, "unix", path)
	}
}
