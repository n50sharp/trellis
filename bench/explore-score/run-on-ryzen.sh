#!/bin/bash
# D108b (Kheira v1.0.7): exploring score. Kheira explores a God's Eye View copy on Ryzen; the skills it saves are scored against the 44 abilities.
#   run-on-ryzen.sh [--minutes N] [--gev DIR] [--save] [--dry-run]
# Same copy-and-WSL pattern as ~/trellis-demo/ryzen-test.sh. This box only packs and copies; the app, the install, the browser and the
# exploring all run in Ryzen's WSL. Progress lines go to ~/trellis-demo/ryzen-tests-live.log (the owner follows it in herdr).
# Last line: EXPLORE_SCORE covers=X working=Y   (or: EXPLORE_SCORE failed: <why>).
# --save keeps the result as bench/explore-score/results/<date>-<commit>.json.  --dry-run prints the plan and touches nothing.
set -u
# Cheng 5 Dec: copies to Ryzen cost CPU on this box; the whole run (pack, copy, wait) runs capped in heavy.slice
if ! grep -q heavy.slice /proc/self/cgroup && [ -z "${RT_CAPPED:-}" ]; then
  RT_CAPPED=1 exec systemd-run --user --scope -q --slice=heavy.slice -E RT_CAPPED=1 -- bash "$0" "$@"; fi
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
MIN=15; GEV=/home/ngom/fleet-workspaces/gods-eye-view/src; SAVE=0; DRY=0
while [ $# -gt 0 ]; do
  case $1 in
    --minutes) MIN=${2:?minutes}; shift 2 ;;
    --gev) GEV=${2:?dir}; shift 2 ;;
    --save) SAVE=1; shift ;;
    --dry-run) DRY=1; shift ;;
    *) echo "EXPLORE_SCORE failed: unknown argument $1"; exit 2 ;;
  esac
done
SHA=$(git -C "$REPO" rev-parse --short=10 HEAD) || { echo "EXPLORE_SCORE failed: not a git checkout"; exit 2; }
LIVE=$HOME/trellis-demo/ryzen-tests-live.log
LOG=/tmp/explore-score-$SHA.log
if [ $DRY = 1 ]; then
  echo "plan: pack $GEV (no .git, node_modules, .env*) and $REPO aux/ + bench/explore-score at $SHA"
  echo "plan: scp both and remote-run.sh to ryzen:D:/kheira-ci/, run it in WSL for $MIN min, stream progress to $LIVE"
  echo "EXPLORE_SCORE plan only (dry run)"; exit 0
fi
[ -d "$GEV" ] || { echo "EXPLORE_SCORE failed: no God's Eye View source at $GEV"; exit 2; }
# one score run at a time: every run uses Ryzen's Chrome on the fixed port 9339, and two at once broke each other (5 Dec 21:20)
exec 9>/tmp/explore-score-ryzen.lock
flock -n 9 || { echo "another score run is going; waiting for it to finish"; flock 9; }
# Cheng 5 Dec ("you are causing a spike in the load"): the app copy was 350 MB, packed and sent on every run through the
# Linux box's network (VirtualBox + Tailscale make each byte cost CPU). Now: graft/ (a code index, not the app) is left out,
# both packs are gzipped, and the app copy is sent only when the app changed (kept on Ryzen under gev-cache/<id>).
GSHA=$( { git -C "$GEV" rev-parse HEAD 2>/dev/null; git -C "$GEV" status --porcelain 2>/dev/null; git -C "$GEV" diff 2>/dev/null; } | sha1sum | cut -c1-12)
T1=/tmp/explore-gev-$GSHA.tar.gz; T2=/tmp/explore-repo-$SHA.tar.gz
# the app's source only: never its git history, installed packages, or any .env file (sign-in keys)
if ssh -o BatchMode=yes ryzen "wsl -e test -f /home/ngomc/kheira-ci/gev-cache/$GSHA.tar.gz" 2>/dev/null; then echo "app copy $GSHA already on Ryzen, not sent again"; T1=; else
nice -n 19 tar -C "$GEV" --exclude=.git --exclude=graft --exclude=node_modules --exclude='.env' --exclude='.env.*' --exclude=qa-artifacts --exclude=screenshots -czf $T1 . || { echo "EXPLORE_SCORE failed: could not pack the app"; exit 2; }
fi
git -C "$REPO" archive --format=tar HEAD aux bench/explore-score | gzip -1 > $T2 || { echo "EXPLORE_SCORE failed: could not pack Kheira"; exit 2; }
echo "===== $(date +%H:%M:%S) Ryzen explore score $SHA: $MIN min" >> $LIVE
RR=/tmp/explore-run-$SHA.sh; { head -1 "$HERE/remote-run.sh"; echo "GSHA=$GSHA"; tail -n +2 "$HERE/remote-run.sh"; } > $RR
{ [ -z "$T1" ] || scp -q -o BatchMode=yes $T1 ryzen:D:/kheira-ci/gev-$GSHA.tar.gz 2>/dev/null; } && scp -q -o BatchMode=yes $T2 ryzen:D:/kheira-ci/explore-$SHA.tar.gz 2>/dev/null && scp -q -o BatchMode=yes $RR ryzen:D:/kheira-ci/explore-run-$SHA.sh 2>/dev/null || { rm -f $T1 $T2 $RR; echo "EXPLORE_SCORE failed: copy to Ryzen failed"; exit 2; }
rm -f $T1 $T2 $RR
ssh -o BatchMode=yes ryzen "wsl -e bash /mnt/d/kheira-ci/explore-run-$SHA.sh $SHA $MIN" 2>/dev/null | tr -d '\r' | tee $LOG | grep --line-buffered -E "^\[[0-9:]{8}\] |^EXPLORE_SCORE|INSTALL_FAILED|SERVER_FAILED|UNPACK_FAILED" | sed -u "s/^/[$SHA] /" >> $LIVE
ssh -o BatchMode=yes ryzen "del D:\\kheira-ci\\explore-run-$SHA.sh" >/dev/null 2>&1
RES=$(awk '/^EXPLORE_RESULT_BEGIN/{on=1;next} /^EXPLORE_RESULT_END/{on=0} on' $LOG)
if [ -n "$RES" ]; then
  if [ $SAVE = 1 ]; then mkdir -p "$HERE/results"; F="$HERE/results/$(date +%F)-$SHA.json"; echo "$RES" > "$F"; echo "saved $F"; fi
  LINE=$(echo "$RES" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s);console.log("EXPLORE_SCORE covers="+r.covers+" working="+r.working)})')
else
  LINE=$(grep -E "^EXPLORE_SCORE|INSTALL_FAILED|SERVER_FAILED|UNPACK_FAILED" $LOG | tail -1)
  LINE="EXPLORE_SCORE failed: ${LINE:-no result (see $LOG)}"
fi
echo "===== $(date +%H:%M:%S) $SHA explore score done" >> $LIVE
echo "$LINE" | tee -a $LIVE
