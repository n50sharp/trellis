//go:build !windows

package main

import (
	"os"

	"trellis.dev/core/internal/api"
)

func isAdmin() bool {
	return os.Geteuid() == 0
}

// listenAdmin opens the admin socket: mode 0600, owned by the daemon user (root in
// production); adminPrincipal admits peer uid 0 only.
func listenAdmin(ep string) (api.Listener, error) {
	return api.Listen(ep)
}
