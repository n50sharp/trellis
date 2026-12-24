#!/usr/bin/env bash
# K63: one full set (4 echo levels, cut, tail, owner, none), one headless browser at a time, Ryzen only.
# usage: bash runset.sh <tag> [branch_static_dir]   (no dir = installed code)
# After every run a bare voice-socket probe (closes cleanly on ready; a killed probe leaks a slot, K63) checks that the run gave its voice slot back (MAX_VOICE_CONNECTIONS=2).
set -u
TAG=$1; BR=${2:-}
L=${LEAD:-45}  # te0: the fake-mic wav starts at browser launch; on a loaded box the page needs >45 s, so LEAD=150 moves the echo later
K=$(cd "$(dirname "$0")" && pwd); K60=$K/k60; W=${WAVDIR:-$TMPDIR/k63wav}
U=https://trellis-overlord-ryzen.tail0abc12.ts.net/mission/static/operate.html
mkdir -p "$W" "$K/$TAG"
cd "$K60"   # mkwav.py reads s1.wav.. from its own folder
[ -f "$W/echo_none.wav" ] || {
  for l in -50 -38 -26 -14 none; do python3 mkwav.py $L $l "$W/echo_$l.wav"; done
  python3 mkwav.py $L -26 "$W/echocut_-26.wav" s1cut.wav
  TONE_BEFORE=13 python3 mkwav.py $((L+10)) -26 "$W/echotail_-26.wav" s3tail.wav
  python3 mkwav.py $(python3 -c "print($L+1.5)") -26 "$W/owner_-26.wav" o1.wav
}
run() { # name wav lead delay [env]
  local name=$1 wav=$2 lead=$3 delay=$4; shift 4
  # te0: ONLY="a b" runs just those names (skip ones already done); a finished run is never rerun
  if [ -n "${ONLY:-}" ] && ! [[ " $ONLY " == *" $name "* ]]; then return; fi
  echo "=== $TAG $name $(date +%T) load$(cut -d" " -f1-3 /proc/loadavg | sed "s/ /,/g")"
  env "$@" ${BR:+BRANCH_STATIC=$BR} timeout ${RUN_TIMEOUT:-170} node "$K/echo_e2e.mjs" $U "$W/$wav" $lead $delay "$K/$TAG/run_$name.json" > "$K/$TAG/log_$name.txt" 2>&1
  echo "rc=$? $(tail -1 "$K/$TAG/log_$name.txt")"
  sleep 3
  timeout 25 node "$K/wsprobe.mjs" quick 2>&1 | grep -E "ready|close" | head -2 | sed 's/^/  probe: /'
}
run -50_0   echo_-50.wav $L 0
run -38_150 echo_-38.wav $L 150
run -26_250 echo_-26.wav $L 250
run -14_0   echo_-14.wav $L 0
run cut_-26_0 echocut_-26.wav $L 0
run tail_-26  echotail_-26.wav $((L+10)) 9700 TONE_BEFORE=13
run owner_-26 owner_-26.wav $(python3 -c "print($L+1.5)") 1500
run none_0  echo_none.wav $L 0
echo "=== $TAG done $(date +%T)"
