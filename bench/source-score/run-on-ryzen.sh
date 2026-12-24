#!/bin/bash
# R134 SRC-4 (Kheira v1.0.8, docs/design/2026-12-06-r134-use-source-code.md section 6.1 and card 8): the source test bench SC1-SC13 on Ryzen against
# a God's Eye View copy. Same copy-and-WSL pattern as bench/explore-score/run-on-ryzen.sh (this box only packs and copies; the app, the install, the
# browser and the cases all run in Ryzen's WSL). Kheira's own install on Ryzen is never touched: the cases run against the bench host (host.mjs).
#   run-on-ryzen.sh [--gev DIR] [--only SC1,SC4] [--save] [--smoke] [--dry-run] [--huge-files N] [--huge-mb N]
# --smoke : no God's Eye View (no npm ci, no app), only the fixture cases (SC3-SC8, SC11, SC12): the quick check that the bench itself works.
# --save  : keeps the result as bench/source-score/results/<date>-<commit>.json.    --dry-run : prints every call each case makes, touches nothing.
# Last lines (always):   SOURCE_SCORE covers=X working=Y pass=N/M   (or: SOURCE_SCORE failed: <why>)      SOURCE_TOKENS used=N measured=true|false
# Progress lines go to ~/trellis-demo/ryzen-tests-live.log (the owner follows it in herdr). One run at a time (the same lock as the explore score:
# both use Ryzen's Chrome on port 9339 and the app on port 42003).
set -u
# Cheng 5 Dec: copies to Ryzen cost CPU on this box; the whole run (pack, copy, wait) runs capped in heavy.slice
if ! grep -q heavy.slice /proc/self/cgroup && [ -z "${RT_CAPPED:-}" ] && systemd-run --user --scope -q --slice=heavy.slice true 2>/dev/null; then  # no user systemd (tests, ssh): run uncapped
  RT_CAPPED=1 exec systemd-run --user --scope -q --slice=heavy.slice -E RT_CAPPED=1 -- bash "$0" "$@"; fi
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
GEV=/home/ngom/fleet-workspaces/gods-eye-view/src; SAVE=0; DRY=0; SMOKE=0; ONLY=""; HUGEF=""; HUGEM=""
while [ $# -gt 0 ]; do
  case $1 in
    --gev) GEV=${2:?dir}; shift 2 ;;
    --only) ONLY=${2:?cases}; shift 2 ;;
    --huge-files) HUGEF=${2:?n}; shift 2 ;;
    --huge-mb) HUGEM=${2:?n}; shift 2 ;;
    --smoke) SMOKE=1; shift ;;
    --save) SAVE=1; shift ;;
    --dry-run) DRY=1; shift ;;
    *) echo "SOURCE_SCORE failed: unknown argument $1"; echo "SOURCE_TOKENS used=0 measured=false"; exit 2 ;;
  esac
done
case $ONLY$HUGEF$HUGEM in *[!A-Za-z0-9,]*) echo "SOURCE_SCORE failed: --only, --huge-files and --huge-mb take plain names and numbers only"; echo "SOURCE_TOKENS used=0 measured=false"; exit 2 ;; esac
SHA=$(git -C "$REPO" rev-parse --short=10 HEAD) || { echo "SOURCE_SCORE failed: not a git checkout"; echo "SOURCE_TOKENS used=0 measured=false"; exit 2; }
LIVE=$HOME/trellis-demo/ryzen-tests-live.log
LOG=/tmp/source-score-$SHA.log
RUNARGS=""; [ -n "$ONLY" ] && RUNARGS="$RUNARGS --only $ONLY"; [ -n "$HUGEF" ] && RUNARGS="$RUNARGS --huge-files $HUGEF"; [ -n "$HUGEM" ] && RUNARGS="$RUNARGS --huge-mb $HUGEM"
[ $SMOKE = 1 ] && [ -z "$ONLY" ] && RUNARGS="$RUNARGS --only SC3,SC4,SC5,SC6,SC7,SC8,SC11,SC12" && [ -z "$HUGEF" ] && RUNARGS="$RUNARGS --huge-files 21000 --huge-mb 40"
if [ $DRY = 1 ]; then
  echo "plan: pack $GEV (no .git, node_modules, graft, .env*) and $REPO auxiliary/ + bench/explore-score + bench/source-score at $SHA"
  echo "plan: scp both and remote-run.sh to ryzen:D:/kheira-ci/, run it in WSL, stream progress to $LIVE; one run at a time (lock /tmp/explore-score-ryzen.lock)"
  echo "plan: in WSL: unpack, install Kheira (pnpm)$([ $SMOKE = 0 ] && echo ", install and serve the app on 127.0.0.1:42003 (npm ci, vite)"), start a Chrome off screen, start the todo fixture app on :42043 and the bench host, run the cases$([ -n "$RUNARGS" ] && echo " ($RUNARGS)")"
  echo "plan: every call each case makes (bench/source-score/run.mjs --dry-run):"
  node "$HERE/run.mjs" --dry-run --gev "$GEV" $RUNARGS || { echo "SOURCE_SCORE failed: the plan could not be printed"; echo "SOURCE_TOKENS used=0 measured=false"; exit 2; }
  exit 0
fi
[ $SMOKE = 1 ] || [ -d "$GEV" ] || { echo "SOURCE_SCORE failed: no God's Eye View source at $GEV"; echo "SOURCE_TOKENS used=0 measured=false"; exit 2; }
# A builder that runs a score inside a factory worktree is silent for 15+ min (or longer, waiting for the lock below); the factory watchdog then
# calls it stalled and blocks the card. A heartbeat line in the card's .sf/stderr.log every 2 min is the activity it watches.
if [ -d .sf ]; then
  ( while sleep 120; do echo "[source-score heartbeat $(date +%H:%M): source run still going or waiting for Ryzen]" >> .sf/stderr.log; done ) &
  HB=$!; trap 'kill $HB 2>/dev/null' EXIT
fi
# one run at a time, and never at the same time as an explore score (same Chrome port 9339, same app port 42003)
exec 9>/tmp/explore-score-ryzen.lock
flock -n 9 || { echo "another score run is going; waiting for it to finish"; flock 9; }
# the app copy is kept on Ryzen under gev-cache/<id> and sent only when the app changed (Cheng 5 Dec: copies cost CPU on this box)
[ -n "${RYZEN_USER:-}" ] || { [ -f /home/ngom/.config/kheira/local.env ] && . /home/ngom/.config/kheira/local.env; }   # private settings, not in the repo
: "${RYZEN_USER:?set RYZEN_USER to the WSL user name on Ryzen}"
T1=; GSHA=none
if [ $SMOKE = 0 ]; then
  GSHA=$( { git -C "$GEV" rev-parse HEAD 2>/dev/null; git -C "$GEV" status --porcelain 2>/dev/null; git -C "$GEV" diff 2>/dev/null; } | sha1sum | cut -c1-12)
  T1=/tmp/source-gev-$GSHA.tar.gz
  if ssh -o BatchMode=yes ryzen "wsl -e test -f /home/$RYZEN_USER/kheira-ci/gev-cache/$GSHA.tar.gz" 2>/dev/null; then echo "app copy $GSHA already on Ryzen, not sent again"; T1=; else
  nice -n 19 tar -C "$GEV" --exclude=.git --exclude=graft --exclude=node_modules --exclude='.env' --exclude='.env.*' --exclude=qa-artifacts --exclude=screenshots -czf $T1 . || { echo "SOURCE_SCORE failed: could not pack the app"; echo "SOURCE_TOKENS used=0 measured=false"; exit 2; }
  fi
fi
T2=/tmp/source-repo-$SHA.tar.gz
git -C "$REPO" archive --format=tar HEAD auxiliary bench/explore-score bench/source-score | gzip -1 > $T2 || { echo "SOURCE_SCORE failed: could not pack Kheira"; echo "SOURCE_TOKENS used=0 measured=false"; exit 2; }
echo "===== $(date +%H:%M:%S) Ryzen source score $SHA$([ $SMOKE = 1 ] && echo ' (smoke)')" >> $LIVE
RR=/tmp/source-run-$SHA.sh; { head -1 "$HERE/remote-run.sh"; echo "GSHA=$GSHA; SMOKE=$SMOKE"; tail -n +2 "$HERE/remote-run.sh"; } > $RR
{ [ -z "$T1" ] || scp -q -o BatchMode=yes $T1 ryzen:D:/kheira-ci/gev-$GSHA.tar.gz 2>/dev/null; } && scp -q -o BatchMode=yes $T2 ryzen:D:/kheira-ci/source-$SHA.tar.gz 2>/dev/null && scp -q -o BatchMode=yes $RR ryzen:D:/kheira-ci/source-run-$SHA.sh 2>/dev/null || { rm -f $T1 $T2 $RR; echo "SOURCE_SCORE failed: copy to Ryzen failed"; echo "SOURCE_TOKENS used=0 measured=false"; exit 2; }
rm -f $T1 $T2 $RR
ssh -o BatchMode=yes ryzen "wsl -e bash /mnt/d/kheira-ci/source-run-$SHA.sh $SHA $RUNARGS" 2>/dev/null | tr -d '\r' | tee $LOG | grep --line-buffered -E "^\[[0-9:]{8}\] |^SC[0-9]+ |^SOURCE_|^release rule|INSTALL_FAILED|SERVER_FAILED|UNPACK_FAILED" | sed -u "s/^/[$SHA] /" >> $LIVE
ssh -o BatchMode=yes ryzen "del D:\\kheira-ci\\source-run-$SHA.sh" >/dev/null 2>&1
RES=$(awk '/^SOURCE_RESULT_BEGIN/{on=1;next} /^SOURCE_RESULT_END/{on=0} on' $LOG)
if [ -n "$RES" ]; then
  if [ $SAVE = 1 ]; then mkdir -p "$HERE/results"; F="$HERE/results/$(date +%F)-$SHA$([ $SMOKE = 1 ] && echo -smoke).json"; echo "$RES" > "$F"; echo "saved $F"; fi
fi
grep -E "\] SC[0-9]+ (PASS|FAIL|SKIP)" $LOG | sed 's/^/  /'
LINE=$(grep -E "^SOURCE_SCORE" $LOG | tail -1)
[ -n "$LINE" ] || { W=$(grep -E "INSTALL_FAILED|SERVER_FAILED|UNPACK_FAILED" $LOG | tail -1); LINE="SOURCE_SCORE failed: ${W:-no result (see $LOG)}"; }
TOK=$(grep -E "^SOURCE_TOKENS" $LOG | tail -1); [ -n "$TOK" ] || TOK="SOURCE_TOKENS used=0 measured=false"
echo "===== $(date +%H:%M:%S) $SHA source score done" >> $LIVE
echo "$LINE" | tee -a $LIVE
echo "$TOK" | tee -a $LIVE
