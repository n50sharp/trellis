//go:build windows

package main

import "trellis.dev/core/internal/priv"

// privDialerForCurrentUser: the pipe named after the user's SID. A LocalSystem core needs no helper.
func privDialerForCurrentUser() priv.Dialer {
	sid, err := priv.OwnerSIDOf()
	if err != nil || sid == "S-1-5-18" {
		return nil
	}
	return priv.PipeDialer(priv.PipeName(sid))
}
