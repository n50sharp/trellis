#!/bin/bash
# D108b (Kheira v1.0.7): the part that runs inside Ryzen's WSL Ubuntu. Started by run-on-ryzen.sh; never run on the Linux box.
#   remote-run.sh <sha> <minutes> [--runs N] [--agent <token cap> <model|default> <provider|default>]
# D108f: with --agent the model key arrives on stdin (one line), is kept in a shell variable and handed to the one node process that runs the
# agent, as its environment only: never an argument, never a file, never printed.
# Unpacks the God's Eye View copy and Kheira's auxiliary/ + this bench from /mnt/d/kheira-ci/, installs both, serves the app on a fixed local
# port, starts a separate Chrome on Windows (real graphics, its own temporary profile, a debugging port) and runs the exploring pass in it
# (D108c: the headless browser inside WSL draws the 3D globe in software and is too busy to answer; if the Windows Chrome cannot be reached it falls back
# to the old way), runs the exploring pass, prints progress lines "[hh:mm:ss] ..." and the result between EXPLORE_RESULT_BEGIN / EXPLORE_RESULT_END.
set -u
SHA=${1:?sha}; MIN=${2:-15}
AGENT_ARGS=()
AGENT_KEY=""
RUNS=1
# D110a: --runs N (back to back exploring passes) comes right after the minutes; the rest of the arguments shift down
if [ "${3:-}" = "--runs" ]; then RUNS=${4:-1}; shift 2; fi
case $RUNS in 1|2|3) ;; *) echo "EXPLORE_SCORE failed: --runs must be 1, 2 or 3"; exit 3 ;; esac
if [ "${3:-}" = "--agent" ]; then
  IFS= read -r -t 30 AGENT_KEY || true
  [ -n "$AGENT_KEY" ] || { echo "EXPLORE_SCORE failed: --agent: no model key arrived"; exit 3; }
  AGENT_ARGS=(--agent --token-cap "${4:-400000}")
  [ "${5:-default}" != "default" ] && AGENT_ARGS+=(--agent-model "$5")
  [ "${6:-default}" != "default" ] && AGENT_ARGS+=(--agent-provider "$6")
fi
PORT=42003
export PATH=$HOME/.local/node/bin:$PATH
R=$HOME/kheira-ci/explore/$SHA
say() { echo "[$(date +%H:%M:%S)] $*"; }
rm -rf "$R" && mkdir -p "$R/gev" "$R/repo" || exit 3
# the app copy is kept under gev-cache/<GSHA> (set by run-on-ryzen.sh) and sent only when the app changed; keep the last 3
C=$HOME/kheira-ci/gev-cache; mkdir -p "$C"
[ -f /mnt/d/kheira-ci/gev-$GSHA.tar.gz ] && mv /mnt/d/kheira-ci/gev-$GSHA.tar.gz "$C/$GSHA.tar.gz"
ls -t "$C"/*.tar.gz 2>/dev/null | tail -n +4 | xargs -r rm -f
tar -xzf "$C/$GSHA.tar.gz" -C "$R/gev" && tar -xzf /mnt/d/kheira-ci/explore-$SHA.tar.gz -C "$R/repo" || { echo "UNPACK_FAILED"; exit 3; }
rm -f /mnt/d/kheira-ci/explore-$SHA.tar.gz
say "=== unpacked: God's Eye View copy + Kheira $SHA"
say "installing the app (npm ci)"
(cd "$R/gev" && npm ci --no-audit --no-fund --loglevel=error >"$R/gev-install.log" 2>&1) || { tail -15 "$R/gev-install.log"; echo "INSTALL_FAILED gev"; exit 3; }
say "installing Kheira (pnpm install)"
(cd "$R/repo/auxiliary" && pnpm install --frozen-lockfile --reporter=silent >"$R/aux-install.log" 2>&1) || { tail -15 "$R/aux-install.log"; echo "INSTALL_FAILED aux"; exit 3; }
say "serving the app on 127.0.0.1:$PORT"
(cd "$R/gev" && exec node_modules/.bin/vite --host 127.0.0.1 --port $PORT --strictPort >"$R/server.log" 2>&1) &
SERVER=$!
trap 'kill $SERVER 2>/dev/null; pkill -P $SERVER 2>/dev/null' EXIT
up=0
for i in $(seq 1 90); do
  curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null && { up=1; break; }
  kill -0 $SERVER 2>/dev/null || break
  sleep 2
done
[ $up = 1 ] || { tail -15 "$R/server.log"; echo "SERVER_FAILED"; exit 3; }
say "the app answers; starting the exploring pass for $MIN min"
OUT=$R/out

# D108c: a separate Chrome on the Windows side, its own temporary profile and debugging port. Never Kheira's install, never its profile.
DPORT=9339
WINCHROME=""
for c in "/mnt/c/Program Files/Google/Chrome/Application/chrome.exe" "/mnt/c/Program Files (x86)/Google/Chrome/Application/chrome.exe" "/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"; do
  [ -x "$c" ] && { WINCHROME=$c; break; }
done
WINTMP=$(cmd.exe /c "echo %TEMP%" 2>/dev/null | tr -d '\r')
WINPROFILE="$WINTMP\\explore-score-$SHA"
stop_win_chrome() {
  # only the Chrome that was started with our own profile folder
  powershell.exe -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { \$_.Name -match 'chrome|msedge' -and \$_.CommandLine -like '*explore-score-$SHA*' } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force -ErrorAction SilentlyContinue }; Remove-Item -Recurse -Force '$WINPROFILE' -ErrorAction SilentlyContinue" >/dev/null 2>&1
}
CONNECT=""
if [ -n "$WINCHROME" ] && [ -n "$WINTMP" ]; then
  # Cheng 6 Dec: the score Chrome popped up over his own Edge/Chrome on Ryzen ("it like overlapping each other"); it now opens
  # off the visible screen and keeps drawing there (no background throttling), so the owner's windows are left alone.
  say "starting a separate Chrome on Windows, off screen (own temporary profile, debugging port $DPORT)"
  "$WINCHROME" --user-data-dir="$WINPROFILE" --remote-debugging-port=$DPORT --no-first-run --no-default-browser-check --window-size=1440,900 --window-position=-2400,0 --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling about:blank >/dev/null 2>&1 &
  GATEWAY=$(ip route 2>/dev/null | awk '/^default/{print $3; exit}')
  for host in 127.0.0.1 $GATEWAY; do
    [ -n "$host" ] || continue
    for i in $(seq 1 10); do
      curl -fsS -m 3 -o /dev/null "http://$host:$DPORT/json/version" 2>/dev/null && { CONNECT="http://$host:$DPORT"; break 2; }
      sleep 2
    done
  done
  if [ -n "$CONNECT" ]; then say "Chrome on Windows answers at $CONNECT"; else say "Chrome on Windows could not be reached from WSL; using the browser inside WSL"; stop_win_chrome; fi
else
  say "no Chrome found on the Windows side; using the browser inside WSL"
fi

EXPLORE_AGENT_KEY="$AGENT_KEY" node "$R/repo/bench/explore-score/run-explore.mjs" --url "http://127.0.0.1:$PORT/" --minutes "$MIN" --out "$OUT" --commit "$SHA" --runs "$RUNS" ${CONNECT:+--connect "$CONNECT"} "${AGENT_ARGS[@]}" 2>&1
rc=$?
AGENT_KEY=""
[ -n "$CONNECT" ] && stop_win_chrome
if [ -f "$OUT/result.json" ]; then echo EXPLORE_RESULT_BEGIN; cat "$OUT/result.json"; echo EXPLORE_RESULT_END; fi
ls -dt "$HOME"/kheira-ci/explore/* | tail -n +4 | xargs -r rm -rf
exit $rc
