package main

// R33 card 2 (docs/spec/notes/r33-user-level-services.md): the agent isolation mode is chosen once at serve start.
// serve_proc.go (not part of this card) feeds the result into accounts.Config.SameUser, supervisor.WithSameUser and
// proc.Service.SameUser, and calls Manager.RecordMode so the ledger holds the choice.

import (
	"fmt"
	"strings"

	"trellis.dev/core/internal/accounts"
)

// resolveAgentMode maps the --isolation value ("auto" or "", "on", "off") to a mode and a plain-words reason.
// auto: isolated only when core is privileged or the privileged helper is present, otherwise same-user.
// on without privilege or helper is refused: it would silently run same-user while the owner believes otherwise.
func resolveAgentMode(isolation string, helperPresent bool) (accounts.Mode, string, error) {
	return resolveAgentModeWith(isolation, helperPresent, accounts.DetectMode(false, false) == accounts.ModeIsolated)
}

func resolveAgentModeWith(isolation string, helperPresent, privileged bool) (accounts.Mode, string, error) {
	switch strings.ToLower(strings.TrimSpace(isolation)) {
	case "", "auto":
		if privileged || helperPresent {
			return accounts.ModeIsolated, "privileged core or helper present", nil
		}
		return accounts.ModeSameUser, "core runs as a normal user and no privileged helper is installed", nil
	case "off":
		return accounts.ModeSameUser, "isolation switched off by the owner", nil
	case "on":
		if privileged || helperPresent {
			return accounts.ModeIsolated, "isolation switched on by the owner", nil
		}
		return "", "", fmt.Errorf("isolation=on needs root/LocalSystem or the privileged helper; neither is present")
	default:
		return "", "", fmt.Errorf("isolation %q: want auto, on or off", isolation)
	}
}
