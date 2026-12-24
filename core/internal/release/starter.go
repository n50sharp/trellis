package release

import "strings"

// The start file of the agent part on Linux, the one ExecStart of trellis-aux.service names. Design:
// docs/v1.5.0/ax13-linux-folders.md 5.3. The text exists only here; `trellisd ctl slot-dir --starter` prints it.

// starterMark is the line that says a start file asks the core for the folders.
const starterMark = "# kheira-starter 2"

// LinuxStarter asks the installed core where everything is. A core before 1.5.0 does not know the question; then the
// old places apply. The exported names make an agent part of 1.4.7 find its sockets and its voice files too.
const LinuxStarter = `#!/bin/sh
` + starterMark + `
B=/opt/trellis/bin
if P=$("$B/trellisd" ctl slot-dir --sh 2>/dev/null); then
	eval "$P"
	export TRELLIS_PANE_SOCKET TRELLIS_CANVAS_SOCKET
else
	S=$(sed -n 's/.*"current"[^"]*"\([ab]\)".*/\1/p' /var/lib/trellis/aux/state.json | head -1)
	SLOTDIR=/var/lib/trellis/aux/$S AGENT_STATE=/var/lib/trellis/aux/state
	AGENT_CONF=/etc/trellis/aux AGENT_RUN=/run/trellis/aux
fi
export TRELLIS_AUX_STATE="$AGENT_STATE" TRELLIS_AUX_CONFIG="$AGENT_CONF"
exec "$B/node" "$SLOTDIR/node_modules/@trellis/aux-node/src/main.js" \
	--socket /run/trellis/core/aux.sock --aux-socket "$AGENT_RUN/aux.sock" \
	--aux-config "$AGENT_CONF" --aux-state "$AGENT_STATE" --interval-ms 1000
`

// linuxStarter14 is the start file that linux-agent-part.sh of 1.4.x wrote (the only old text the core may replace).
const linuxStarter14 = `#!/bin/sh
SLOT=$(sed -n 's/.*"current"[^"]*"\([ab]\)".*/\1/p' /var/lib/trellis/aux/state.json | head -1)
exec /opt/trellis/bin/node "/var/lib/trellis/aux/$SLOT/node_modules/@trellis/aux-node/src/main.js" \
	--socket /run/trellis/core/aux.sock --aux-socket /run/trellis/aux/aux.sock \
	--aux-config /etc/trellis/aux --aux-state /var/lib/trellis/aux/state --interval-ms 1000
`

// asksTheCore reports whether a start file has the mark on a line of its own.
func asksTheCore(text string) bool {
	return strings.Contains("\n"+text+"\n", "\n"+starterMark+"\n")
}
