#!/bin/sh
# Kheira on Linux: set up the agent part on a new machine (needed once; the installer does not do it).
# Run as root. Usage:
#   sh linux-agent-part.sh packages               before install.sh: the system packages
#   sh linux-agent-part.sh <overlord|missioner>   within 10 minutes after install.sh: the agent part
# Kheira withdraws the agent bundle when nothing runs it for 10 minutes, and then refuses the same bundle again.
# Run it once more on a machine whose start file was made by hand: its settings and its state come along.
# The folders and the start file come from the core: docs/v1.5.0/ax13-linux-folders.md 5.3 and 5.6.
# For tests only: TRELLIS_ROOT=<dir> goes in front of every fixed path, TRELLIS_BIN=<dir> is the folder of trellisd.
set -eu
if [ "${1:-}" = packages ]; then
	export DEBIAN_FRONTEND=noninteractive
	apt-get update -qq
	apt-get install -y -qq curl unzip ca-certificates bubblewrap fonts-dejavu-core iproute2 procps libatomic1 libnss3 libnspr4 \
		libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libpango-1.0-0 libcairo2 libxshmfence1 \
		libdbus-1-3 libexpat1 libxcb1 libx11-6 libxext6 libglib2.0-0 >/dev/null
	apt-get install -y -qq libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libasound2t64 >/dev/null 2>&1 ||
		apt-get install -y -qq libatk1.0-0 libatk-bridge2.0-0 libcups2 libasound2 >/dev/null
	echo "packages ready"
	exit 0
fi
AGENT=${1:?usage: sh linux-agent-part.sh <overlord|missioner>}
case $AGENT in
overlord) ROLE=planner PERSONA="You are the Kheira overlord, the planner for the owner's machines." ;;
missioner) ROLE=tester PERSONA="You are a Kheira minion agent. You do the owner's missions on this machine." ;;
*) echo "the agent is overlord (main machine) or missioner (every other machine)" >&2; exit 2 ;;
esac
ROOT=${TRELLIS_ROOT:-}
BIN=${TRELLIS_BIN:-$ROOT/opt/trellis/bin}
CORE=$ROOT/var/lib/trellis/core
LOG=$ROOT/var/log/trellis/aux.log
RUN=$ROOT/usr/local/sbin/trellis-aux-run
UNIT=$ROOT/etc/systemd/system/trellis-aux.service

# The core says where the agent part lives: SLOTDIR, AGENT_STATE and AGENT_CONF.
PLACES=$("$BIN/trellisd" ctl slot-dir --sh) ||
	{ echo "no active agent bundle: install Kheira first, then run this within 10 minutes" >&2; exit 1; }
eval "$PLACES"

# A machine set up by hand can keep its folders somewhere else. Look before anything is stopped or written.
stop() {
	echo "$1 Nothing was changed." >&2
	exit 1
}

# What the unit runs today: its own line, or the start file that line names.
UNIT_LINE=$(systemctl show -p ExecStart --value trellis-aux.service) || stop "systemd does not say what trellis-aux.service runs."
TODAY=$UNIT_LINE
case $UNIT_LINE in
*--aux-state* | *--aux-config*) ;;
*)
	set -f
	for w in $UNIT_LINE; do
		w=${w#path=}
		if [ -f "$w" ] && head -n 1 "$w" | grep -q '^#!.*sh'; then
			TODAY=$(cat "$w")
			break
		fi
	done
	set +f
	;;
esac
if printf '%s\n' "$TODAY" | grep -qx '# kheira-starter 2'; then UNIT_ASKS=1 TODAY=; else UNIT_ASKS=; fi

# given <flag>: the folder the agent part gets with this flag today; empty when there is none, "?" when it is not one plain path.
given() {
	printf '%s\n' "$TODAY" | awk -v flag="$1" '
		/^[ \t]*#/ { next }
		{
			sub(/\\$/, "")
			gsub(flag "=", flag " ")
			n = split($0, w)
			for (i = 1; i <= n; i++) {
				if (!take) {
					take = (w[i] == flag)
					if (!take && index(w[i], flag)) found = "?" # the flag is there in a form this does not read
					continue
				}
				take = 0
				v = w[i]
				if (v ~ /^"[^"]*"$/ || v ~ /^\047[^\047]*\047$/) v = substr(v, 2, length(v) - 2)
				if (v !~ /^\/[A-Za-z0-9_.\/+@:,-]*$/) v = "?"
				if (v != "/") sub(/\/+$/, "", v)
				if (found != "" && found != v) v = "?"
				found = v
			}
		}
		END { print take ? "?" : found }'
}

# holds <folder> [<name>]: there is a file in it, at any depth. A folder <name> at its top does not count.
holds() {
	(cd "$1" 2>/dev/null && find . -path "./${2:-.}" -type d -prune -o ! -type d -print) | grep -q .
}

# must_move <today> <core> <other> [voice]: the folder of today has to get the name the core gives. It stops the script when that
# would lose something. <other> is the other agent folder of today.
must_move() {
	[ -n "$1" ] && ! [ "$1" -ef "$2" ] && holds "$1" || return 1
	if holds "$2" ${4:-}; then
		stop "Both $1 and $2 hold files, and Kheira uses only $2. Move the one you do not need out of the way, then run this again."
	fi
	if holds "$1/voice" && holds "$2/voice"; then
		stop "Both $1/voice and $2/voice hold files. Move the one you do not need out of the way, then run this again."
	fi
	for d in "$2" "$3" "$AGENT_STATE" "$AGENT_CONF" "$SLOTDIR" "$CORE" "$BIN"; do
		case $(readlink -m "$d")/ in
		"$(readlink -m "$1")"/*) stop "$1 cannot become $2, because $d is the same folder or lies inside it. Give each its own folder, then run this again." ;;
		esac
	done
	d=$2
	while [ ! -e "$d" ]; do d=$(dirname "$d"); done
	if [ -L "$1" ] || [ -L "$2" ] || [ "$(stat -L -c %d "$1")" != "$(stat -L -c %d "$d")" ]; then
		stop "$1 cannot be renamed to $2: one of them is a link or on another disk. Move the files there by hand, then run this again."
	fi
}

# move <today> <core>: a rename. Voice files the core's folder already has come along.
move() {
	if holds "$2/voice"; then
		[ ! -e "$1/voice" ] || find "$1/voice" -depth -type d -exec rmdir {} +
		mv -T "$2/voice" "$1/voice"
	fi
	[ ! -e "$2" ] || find "$2" -depth -type d -exec rmdir {} +
	mkdir -p "$(dirname "$2")"
	mv -T "$1" "$2"
	echo "$1 is now $2"
}

OLD_STATE=$(given --aux-state)
OLD_CONF=$(given --aux-config)
# check_given <flag> <today> <core> [voice]: not readable, or not there at all while the core's folder has nothing: do not guess.
check_given() {
	[ "$2" != "?" ] ||
		stop "The start file of trellis-aux.service gives $1 not as one full folder name. Write the full name there, then run this again."
	[ -z "$UNIT_LINE" ] || [ -n "$UNIT_ASKS$2" ] || holds "$3" ${4:-} ||
		stop "I cannot see which folder trellis-aux.service uses today, and $3 is empty. Write $1 <full folder name> in its start file, then run this again."
}
check_given --aux-state "$OLD_STATE" "$AGENT_STATE" voice
check_given --aux-config "$OLD_CONF" "$AGENT_CONF"
MOVE_STATE= MOVE_CONF=
if must_move "$OLD_STATE" "$AGENT_STATE" "${OLD_CONF:-$AGENT_CONF}" voice; then MOVE_STATE=1; fi
if must_move "$OLD_CONF" "$AGENT_CONF" "${OLD_STATE:-$AGENT_STATE}"; then MOVE_CONF=1; fi

# 1. Kheira's own browser (the Windows installer brings it, the Linux one does not), before the stop: a download can fail.
# Version and checksums: packaging/platform-pack.json.
CHROME=$ROOT/opt/trellis/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell
CHROME_SHA=ed65d54a43663fa60ed8a277329fe73f307c31dd5b5db8dcfe91fda4274cf963
if [ "$(uname -m)" = x86_64 ] && [ ! -x "$CHROME" ]; then
	Z=$(mktemp)
	curl -fsSL -o "$Z" https://storage.googleapis.com/chrome-for-testing-public/158.0.8127.36/linux64/chrome-headless-shell-linux64.zip
	echo "2d3a23017323c54fd457a678e4351f895c4076d8050e39d5aa6247f93448b73a  $Z" | sha256sum -c - >/dev/null
	mkdir -p "$ROOT/opt/trellis/chrome-headless-shell"
	unzip -q -o "$Z" -d "$ROOT/opt/trellis/chrome-headless-shell"
	rm -f "$Z"
	chmod -R a+rX "$ROOT/opt/trellis/chrome-headless-shell"
fi

# 2. The folders, the start file and the unit change together, before any other step that can fail.
"$BIN/trellisd" ctl slot-dir --starter >"$RUN.new" ||
	{ rm -f "$RUN.new"; echo "the core does not give the start file of the agent part; nothing was stopped" >&2; exit 1; }
chmod 0755 "$RUN.new"

[ -z "$UNIT_LINE" ] || systemctl stop trellis-aux.service
systemctl stop trellis-boot.service
[ -z "$MOVE_STATE" ] || move "$OLD_STATE" "$AGENT_STATE"
[ -z "$MOVE_CONF" ] || move "$OLD_CONF" "$AGENT_CONF"
mv -f "$RUN.new" "$RUN"
cat >"$UNIT" <<'EOF'
[Unit]
Description=Kheira agent part
After=trellis-boot.service
Requires=trellis-boot.service

[Service]
ExecStart=/usr/local/sbin/trellis-aux-run
StandardOutput=append:/var/log/trellis/aux.log
StandardError=append:/var/log/trellis/aux.log
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload

# 3. Kheira may use its browser, and the Node program that comes inside the bundle.
if [ -x "$CHROME" ] && ! grep -q '^\[pane\]' "$ROOT/etc/trellis/core.toml"; then
	printf '\n[pane]\nenabled = true\nchromium_path = "%s"\nchromium_sha256 = "%s"\n' "$CHROME" "$CHROME_SHA" >>"$ROOT/etc/trellis/core.toml"
fi
install -m 0755 "$SLOTDIR/node" "$BIN/node"

# 4. The agent's own account and its settings file (Welcome fills in the model you choose).
"$BIN/trellisd" ctl agent list --state-dir "$CORE" --ledger "$CORE/ledger.db" | grep -qw "$AGENT" ||
	"$BIN/trellisd" ctl agent create --state-dir "$CORE" --ledger "$CORE/ledger.db" "$AGENT"
mkdir -p "$AGENT_CONF/agents" "$AGENT_STATE" "$ROOT/var/log/trellis"
[ -f "$AGENT_CONF/agents/$AGENT.toml" ] || cat >"$AGENT_CONF/agents/$AGENT.toml" <<EOF
persona = "$PERSONA"
role = "$ROLE"
model = "deepseek/deepseek-v4-flash-0731"
toolsets = ["files", "web", "memory", "history", "escalation", "pane", "skills"]
EOF

# 5. Start both. Only a ready line written from here on counts.
BEFORE=$(cat "$LOG" 2>/dev/null | wc -c)
systemctl start trellis-boot.service
systemctl enable --now trellis-aux.service

i=0
until tail -c +$((BEFORE + 1)) "$LOG" 2>/dev/null | grep -q 'aux-node ready'; do
	i=$((i + 1)); [ $i -lt 60 ] || { echo "not ready after 2 minutes, see $LOG" >&2; exit 1; }
	sleep 2
done
echo "Kheira agent part is running ($AGENT)"
