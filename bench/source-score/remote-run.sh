#!/bin/bash
# R134 SRC-4: the part that runs inside Ryzen's WSL Ubuntu. Started by run-on-ryzen.sh; never run on the Linux box.
#   remote-run.sh <sha> [run.mjs arguments]        (GSHA and SMOKE are put in line 2 by run-on-ryzen.sh)
# Unpacks the God's Eye View copy and Kheira's auxiliary/ + the two bench folders from /mnt/d/kheira-ci/, installs, serves the app on a fixed local port,
# starts a separate Chrome on Windows (own temporary profile, off screen, debugging port; same as bench/explore-score/remote-run.sh), then runs the
# cases with run.mjs and prints the result between SOURCE_RESULT_BEGIN / SOURCE_RESULT_END. Progress lines are "[hh:mm:ss] ...".
# Kheira's own install on Ryzen is never touched: everything lives under ~/kheira-ci/source/<sha>.
set -u
SHA=${1:?sha}; shift
PORT=42003
export PATH=$HOME/.local/node/bin:$PATH
R=$HOME/kheira-ci/source/$SHA
say() { echo "[$(date +%H:%M:%S)] $*"; }
rm -rf "$R" && mkdir -p "$R/gev" "$R/repo" "$R/out" || exit 3
tar -xzf /mnt/d/kheira-ci/source-$SHA.tar.gz -C "$R/repo" || { echo "UNPACK_FAILED"; exit 3; }
rm -f /mnt/d/kheira-ci/source-$SHA.tar.gz
if [ "$SMOKE" = 0 ]; then
  C=$HOME/kheira-ci/gev-cache; mkdir -p "$C"
  [ -f /mnt/d/kheira-ci/gev-$GSHA.tar.gz ] && mv /mnt/d/kheira-ci/gev-$GSHA.tar.gz "$C/$GSHA.tar.gz"
  ls -t "$C"/*.tar.gz 2>/dev/null | tail -n +4 | xargs -r rm -f
  tar -xzf "$C/$GSHA.tar.gz" -C "$R/gev" || { echo "UNPACK_FAILED"; exit 3; }
fi
say "=== unpacked: Kheira $SHA$([ "$SMOKE" = 0 ] && echo " + God's Eye View copy")"
say "installing Kheira (pnpm install)"
(cd "$R/repo/auxiliary" && pnpm install --frozen-lockfile --reporter=silent >"$R/aux-install.log" 2>&1) || { tail -15 "$R/aux-install.log"; echo "INSTALL_FAILED aux"; exit 3; }
SERVER=""
CONNECT=""
WINCHROME=""
if [ "$SMOKE" = 0 ]; then
  say "installing the app (npm ci)"
  (cd "$R/gev" && npm ci --no-audit --no-fund --loglevel=error >"$R/gev-install.log" 2>&1) || { tail -15 "$R/gev-install.log"; echo "INSTALL_FAILED gev"; exit 3; }
  say "serving the app on 127.0.0.1:$PORT"
  (cd "$R/gev" && exec node_modules/.bin/vite --host 127.0.0.1 --port $PORT --strictPort >"$R/server.log" 2>&1) &
  SERVER=$!
  up=0
  for i in $(seq 1 90); do
    curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null && { up=1; break; }
    kill -0 $SERVER 2>/dev/null || break
    sleep 2
  done
  [ $up = 1 ] || { tail -15 "$R/server.log"; echo "SERVER_FAILED"; exit 3; }
  say "the app answers"
  # a separate Chrome on the Windows side, its own temporary profile and debugging port, off screen (Cheng 6 Dec). Never Kheira's install or profile.
  DPORT=9339
  for c in "/mnt/c/Program Files/Google/Chrome/Application/chrome.exe" "/mnt/c/Program Files (x86)/Google/Chrome/Application/chrome.exe" "/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"; do
    [ -x "$c" ] && { WINCHROME=$c; break; }
  done
  WINTMP=$(cmd.exe /c "echo %TEMP%" 2>/dev/null | tr -d '\r')
  WINPROFILE="$WINTMP\\source-score-$SHA"
  stop_win_chrome() {
    powershell.exe -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { \$_.Name -match 'chrome|msedge' -and \$_.CommandLine -like '*source-score-$SHA*' } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force -ErrorAction SilentlyContinue }; Remove-Item -Recurse -Force '$WINPROFILE' -ErrorAction SilentlyContinue" >/dev/null 2>&1
  }
  if [ -n "$WINCHROME" ] && [ -n "$WINTMP" ]; then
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
    if [ -n "$CONNECT" ]; then say "Chrome on Windows answers at $CONNECT"; else say "Chrome on Windows could not be reached from WSL; the cases run without a browser (address skills cannot be tried)"; stop_win_chrome; fi
  else
    say "no Chrome found on the Windows side; the cases run without a browser (address skills cannot be tried)"
  fi
fi
cleanup() { [ -n "$SERVER" ] && { kill $SERVER 2>/dev/null; pkill -P $SERVER 2>/dev/null; }; [ -n "$CONNECT" ] && stop_win_chrome; chmod -R u+rwx "$R/work" 2>/dev/null; }
trap cleanup EXIT
say "running the cases"
GEVARGS=(); [ "$SMOKE" = 0 ] && GEVARGS=(--gev "$R/gev" --gev-url "http://127.0.0.1:$PORT" --plant-secrets) || GEVARGS=(--gev "$R/gev")
node "$R/repo/bench/source-score/run.mjs" "${GEVARGS[@]}" ${CONNECT:+--chrome-connect "$CONNECT"} --work "$R/work" --save "$R/out/result.json" "$@" 2>&1
rc=$?
if [ -f "$R/out/result.json" ]; then echo SOURCE_RESULT_BEGIN; cat "$R/out/result.json"; echo SOURCE_RESULT_END; fi
ls -dt "$HOME"/kheira-ci/source/* | tail -n +4 | xargs -r rm -rf
exit $rc
