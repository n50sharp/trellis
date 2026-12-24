#!/bin/bash
# K48 page-chat regression: READ-ONLY reads on the Windows node over ssh. Nothing is copied to the node and nothing is changed:
# PowerShell travels as -EncodedCommand, a node probe travels base64 in an env var and is imported from a data: URL.
#   remote.sh node <script.mjs> [args...]   run a read-only node probe with the node's own node.exe
#   remote.sh audit <since-iso>             guard_notice events since <since> (decrypted by the node's own CLI), JSON
#   remote.sh session <session> <limit>     stored session messages (decrypted by the node's own CLI), JSON
#   remote.sh auxstart                      start time (UTC, ISO) of the aux-node process (for --restart-check)
# Env: REGRESS_SSH_HOST (default effibit01), REGRESS_SSH_KEY (default ~/.ssh/id_ed25519_ryzen), REGRESS_SSH_USER (optional),
#      REGRESS_NODE_EXE, REGRESS_TRELLISD (default the standard Trellis install paths), REGRESS_CLI_JS (default: in the active
#      slot, which the node's trellisd names with `ctl slot-dir`; a core older than 1.5.0 cannot, then set it by hand).
set -u
D=$(dirname "$(readlink -f "$0")")
HOST=${REGRESS_SSH_HOST:-effibit01}
KEY=${REGRESS_SSH_KEY:-$HOME/.ssh/id_ed25519_ryzen}
TARGET=$HOST; [ -n "${REGRESS_SSH_USER:-}" ] && TARGET="$REGRESS_SSH_USER@$HOST"
NODE_EXE=${REGRESS_NODE_EXE:-'C:\Program Files\Trellis\bin\node.exe'}
TRELLISD=${REGRESS_TRELLISD:-'C:\Program Files\Trellis\bin\trellisd.exe'}

ps_run() {  # stdin: PowerShell text
  local enc
  enc=$(iconv -f utf-8 -t utf-16le | base64 -w0)
  ssh -o BatchMode=yes -o ConnectTimeout=15 -o IdentitiesOnly=yes -i "$KEY" "$TARGET" \
    "powershell -NoProfile -NonInteractive -EncodedCommand $enc" 2>&1 </dev/null |
    tr -d '\r' | grep -v "CLIXML\|<Objs\|post-quantum\|store now\|pq.html"
}

cli() {  # the node's own trellis CLI, UTF-8 out
  local find_cli="\$cli = '${REGRESS_CLI_JS:-}'"
  [ -n "${REGRESS_CLI_JS:-}" ] || find_cli="\$slot = & '$TRELLISD' ctl slot-dir
if (\$LASTEXITCODE -ne 0 -or -not \$slot) { 'the node does not name its active slot: set REGRESS_CLI_JS'; exit 1 }
\$cli = \"\$slot\node_modules\@trellis\cli\src\main.js\""
  ps_run <<EOF
\$env:NODE_NO_WARNINGS = '1'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$find_cli
& '$NODE_EXE' \$cli $* 2>&1 | ForEach-Object { "\$_" }
EOF
}

case "${1:-}" in
  node)
    S=$2; shift 2
    SRC=$(sed 's/process\.argv\.slice(2)/JSON.parse(process.env.REGRESS_ARGS)/' "$S" | base64 -w0)
    ARGS=$(python3 -I -c 'import json,sys;print(json.dumps(sys.argv[1:]))' "$@")
    ps_run <<EOF
\$env:NODE_NO_WARNINGS='1'
\$env:REGRESS_SRC='$SRC'
\$env:REGRESS_ARGS='$ARGS'
& '$NODE_EXE' --input-type=module -e "await import('data:text/javascript;base64,' + process.env.REGRESS_SRC)" 2>&1 | ForEach-Object { "\$_" }
EOF
    ;;
  audit) cli audit --kind guard_notice --since "$2" --limit 500 --json ;;
  session) cli session show missioner "$2" --limit "$3" --json ;;
  auxstart)
    ps_run <<'EOF'
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*--aux-state*' } | ForEach-Object { $_.CreationDate.ToUniversalTime().ToString('o') }
EOF
    ;;
  *) echo "usage: remote.sh node|audit|session|auxstart ..." >&2; exit 2 ;;
esac
