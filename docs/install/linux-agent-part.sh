#!/bin/sh
# Kheira on Linux: set up the agent part on a new machine (needed once; the installer does not do it).
# Run as root. Usage:
#   sh linux-agent-part.sh packages               before install.sh: the system packages
#   sh linux-agent-part.sh <overlord|missioner>   within 10 minutes after install.sh: the agent part
# Kheira withdraws the agent bundle when nothing runs it for 10 minutes, and then refuses the same bundle again.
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
CORE=/var/lib/trellis/core
CONF=/etc/trellis/aux
STATE=/var/lib/trellis/aux/state
SLOT=$(sed -n 's/.*"current"[^"]*"\([ab]\)".*/\1/p' /var/lib/trellis/aux/state.json | head -1)
[ -n "$SLOT" ] || { echo "no active agent bundle: install Kheira first, then run this within 10 minutes" >&2; exit 1; }

systemctl stop trellis-aux.service 2>/dev/null || true
systemctl stop trellis-boot.service

# 1. The Node program that comes inside the bundle.
install -m 0755 "/var/lib/trellis/aux/$SLOT/node" /opt/trellis/bin/node

# 2. The agent's own account and its settings file (Welcome fills in the model you choose).
/opt/trellis/bin/trellisd ctl agent list --state-dir "$CORE" --ledger "$CORE/ledger.db" | grep -qw "$AGENT" ||
	/opt/trellis/bin/trellisd ctl agent create --state-dir "$CORE" --ledger "$CORE/ledger.db" "$AGENT"
mkdir -p "$CONF/agents" "$STATE" /var/log/trellis
[ -f "$CONF/agents/$AGENT.toml" ] || cat >"$CONF/agents/$AGENT.toml" <<EOF
persona = "$PERSONA"
role = "$ROLE"
model = "deepseek/deepseek-v4-flash-0731"
toolsets = ["files", "web", "memory", "history", "escalation", "pane", "skills"]
EOF

# 3. Kheira's own browser (the Windows installer brings it, the Linux one does not). Version and checksums: packaging/platform-pack.json.
CHROME=/opt/trellis/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell
CHROME_SHA=ed65d54a43663fa60ed8a277329fe73f307c31dd5b5db8dcfe91fda4274cf963
if [ "$(uname -m)" = x86_64 ] && [ ! -x "$CHROME" ]; then
	Z=$(mktemp)
	curl -fsSL -o "$Z" https://storage.googleapis.com/chrome-for-testing-public/158.0.8127.36/linux64/chrome-headless-shell-linux64.zip
	echo "2d3a23017323c54fd457a678e4351f895c4076d8050e39d5aa6247f93448b73a  $Z" | sha256sum -c - >/dev/null
	mkdir -p /opt/trellis/chrome-headless-shell
	unzip -q -o "$Z" -d /opt/trellis/chrome-headless-shell
	rm -f "$Z"
	chmod -R a+rX /opt/trellis/chrome-headless-shell
fi
if [ -x "$CHROME" ] && ! grep -q '^\[pane\]' /etc/trellis/core.toml; then
	printf '\n[pane]\nenabled = true\nchromium_path = "%s"\nchromium_sha256 = "%s"\n' "$CHROME" "$CHROME_SHA" >>/etc/trellis/core.toml
fi

# 4. A service that always runs the active bundle.
cat >/usr/local/sbin/trellis-aux-run <<'EOF'
#!/bin/sh
SLOT=$(sed -n 's/.*"current"[^"]*"\([ab]\)".*/\1/p' /var/lib/trellis/aux/state.json | head -1)
exec /opt/trellis/bin/node "/var/lib/trellis/aux/$SLOT/node_modules/@trellis/aux-node/src/main.js" \
	--socket /run/trellis/core/aux.sock --aux-socket /run/trellis/aux/aux.sock \
	--aux-config /etc/trellis/aux --aux-state /var/lib/trellis/aux/state --interval-ms 1000
EOF
chmod 0755 /usr/local/sbin/trellis-aux-run
cat >/etc/systemd/system/trellis-aux.service <<'EOF'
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
systemctl start trellis-boot.service
systemctl enable --now trellis-aux.service

i=0
until grep -q 'aux-node ready' /var/log/trellis/aux.log 2>/dev/null; do
	i=$((i + 1)); [ $i -lt 60 ] || { echo "not ready after 2 minutes, see /var/log/trellis/aux.log" >&2; exit 1; }
	sleep 2
done
echo "Kheira agent part is running ($AGENT)"
