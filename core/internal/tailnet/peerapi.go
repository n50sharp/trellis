package tailnet

// T073 (spec 006 scenario 8 "Minion never listens", docs/spec/03-architecture.md tailnet section): every tsnet
// node starts Tailscale's built-in PeerAPI server (Taildrop, peer DNS) on a random tailnet port unless the
// binary is built with -tags ts_omit_peerapiserver. Trellis uses none of it, so release builds omit it
// (scripts/go-tags.sh) and a build that still has it warns at Start and in `trellisd doctor`.

import (
	"log/slog"

	"tailscale.com/feature/buildfeatures"
)

// PeerAPIBuildTag is the Go build tag that removes Tailscale's PeerAPI server from the binary.
const PeerAPIBuildTag = "ts_omit_peerapiserver"

// PeerAPIFix is the exact remedy shown when the PeerAPI server is compiled in.
const PeerAPIFix = "rebuild with -tags " + PeerAPIBuildTag

// PeerAPIWarning is the line logged at Start when the PeerAPI server is compiled in.
const PeerAPIWarning = "WARNING: Tailscale PeerAPI server is compiled into this trellisd; tsnet will open a TCP " +
	"listener on a random tailnet port (minions must never listen); " + PeerAPIFix

// PeerAPIServerCompiled reports whether this binary was built with Tailscale's PeerAPI server, i.e. without
// -tags ts_omit_peerapiserver.
func PeerAPIServerCompiled() bool { return buildfeatures.HasPeerAPIServer }

// peerAPICompiled is what Start consults; tests swap it to exercise both build settings in one run.
var peerAPICompiled = PeerAPIServerCompiled

// warnPeerAPI logs PeerAPIWarning to the node's log ring and to the process logger.
func warnPeerAPI(ring *LogRing) {
	ring.Logf("%s", PeerAPIWarning)
	slog.Warn(PeerAPIWarning, "component", "tailnet", "code", "peerapi_compiled_in", "fix", PeerAPIFix)
}
