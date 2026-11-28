//go:build !windows

package main

import (
	"os"

	"trellis.dev/core/internal/priv"
)

// privDialerForCurrentUser: /run/trellis-priv/<uid>.sock. Root core needs no helper.
func privDialerForCurrentUser() priv.Dialer {
	uid := os.Getuid()
	if uid == 0 {
		return nil
	}
	return priv.UnixDialer(priv.SocketPath(uid))
}
