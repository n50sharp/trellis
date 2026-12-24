#!/bin/bash
# D108b (Kheira v1.0.7): exploring score. Kheira explores a God's Eye View copy on Ryzen; the skills it saves are scored against the 44 abilities.
#   run-on-ryzen.sh [--minutes N] [--runs N] [--gev DIR] [--save] [--dry-run] [--agent [--token-cap N] [--agent-model ID] [--agent-provider ID] [--agent-key-file F]]
# D108f: --agent also runs the agent's own exploring turn (a real model, costs tokens; default cap 400000 per run). The model key is looked up
# on this box (EXPLORE_AGENT_KEY, --agent-key-file, NOUS_API_KEY, the demo folder's secrets/nous.key), goes to Ryzen on stdin for this run only
# (never on a command line, in a file, in the results or in any log) and the run ends with: EXPLORE_TOKENS used=N cap=N capHit=false.
# Same copy-and-WSL pattern as ~/trellis-demo/ryzen-test.sh. This box only packs and copies; the app, the install, the browser and the
# exploring all run in Ryzen's WSL. Progress lines go to ~/trellis-demo/ryzen-tests-live.log (the owner follows it in herdr).
# Last line: EXPLORE_SCORE covers=X working=Y via_tool=T via_read=R via_screen=S read_ops=N (skills per way; N read operations)   (or: EXPLORE_SCORE failed: <why>).
# --save keeps the result as bench/explore-score/results/<date>-<commit>.json (with --agent: <date>-<commit>-agent.json).  --dry-run prints the plan and touches nothing.
set -u
# Cheng 5 Dec: copies to Ryzen cost CPU on this box; the whole run (pack, copy, wait) runs capped in heavy.slice
if ! grep -q heavy.slice /proc/self/cgroup && [ -z "${RT_CAPPED:-}" ] && systemd-run --user --scope -q --slice=heavy.slice true 2>/dev/null; then  # no user systemd (tests, ssh): run uncapped
  RT_CAPPED=1 exec systemd-run --user --scope -q --slice=heavy.slice -E RT_CAPPED=1 -- bash "$0" "$@"; fi
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
MIN=15; RUNS=1; GEV=/home/ngom/fleet-workspaces/gods-eye-view/src; SAVE=0; DRY=0
AGENT=0; CAP=400000; AMODEL=""; APROV=""; AKEYFILE=""
while [ $# -gt 0 ]; do
  case $1 in
    --agent) AGENT=1; shift ;;
    --token-cap) CAP=${2:?tokens}; shift 2 ;;
    --agent-model) AMODEL=${2:?model}; shift 2 ;;
    --agent-provider) APROV=${2:?provider}; shift 2 ;;
    --agent-key-file) AKEYFILE=${2:?file}; shift 2 ;;
    --minutes) MIN=${2:?minutes}; shift 2 ;;
    --runs) RUNS=${2:?runs}; shift 2 ;;
    --gev) GEV=${2:?dir}; shift 2 ;;
    --save) SAVE=1; shift ;;
    --dry-run) DRY=1; shift ;;
    *) echo "EXPLORE_SCORE failed: unknown argument $1"; exit 2 ;;
  esac
done
case $RUNS in 1|2|3) ;; *) echo "EXPLORE_SCORE failed: --runs must be 1, 2 or 3 (exploring passes back to back on the same copy)"; exit 2 ;; esac
[ $AGENT = 1 ] && [ "$RUNS" != 1 ] && { echo "EXPLORE_SCORE failed: --runs is for the run without --agent"; exit 2; }
# D108f: --agent needs a model key: refuse first (before anything is packed or copied), and never print it
KEY=""
if [ $AGENT = 1 ]; then
  case $CAP in ''|*[!0-9]*) echo "EXPLORE_SCORE failed: --token-cap must be a whole number (the most model tokens the agent may use)"; exit 2 ;; esac
  [ "$CAP" -ge 1000 ] && [ "$CAP" -le 5000000 ] || { echo "EXPLORE_SCORE failed: --token-cap must be from 1000 to 5000000"; exit 2; }
  for v in "$AMODEL" "$APROV"; do case $v in *[!A-Za-z0-9/._:-]*) echo "EXPLORE_SCORE failed: --agent-model and --agent-provider take plain names only"; exit 2 ;; esac; done
  KFARG=(); [ -n "$AKEYFILE" ] && KFARG=(--agent-key-file "$AKEYFILE")
  KEY=$(node "$HERE/agent-key.mjs" "${KFARG[@]}" 2>/dev/null) || KEY=""
  if [ -z "$KEY" ]; then
    echo "EXPLORE_SCORE failed: --agent needs a model key and none was found: set EXPLORE_AGENT_KEY, or put the key in the demo folder's secrets/nous.key, or name a file with --agent-key-file (the key is only used for the run and is never written to the results or logs)"
    exit 2
  fi
  KSRC=$(node "$HERE/agent-key.mjs" --source "${KFARG[@]}" 2>/dev/null)
fi
SHA=$(git -C "$REPO" rev-parse --short=10 HEAD) || { echo "EXPLORE_SCORE failed: not a git checkout"; exit 2; }
LIVE=$HOME/trellis-demo/ryzen-tests-live.log
LOG=/tmp/explore-score-$SHA.log
if [ $DRY = 1 ]; then
  echo "plan: pack $GEV (no .git, node_modules, .env*) and $REPO auxiliary/ + bench/explore-score at $SHA"
  echo "plan: scp both and remote-run.sh to ryzen:D:/kheira-ci/, run it in WSL for $MIN min$([ "$RUNS" != 1 ] && echo " x $RUNS runs back to back"), stream progress to $LIVE"
  [ $AGENT = 1 ] && echo "plan: agent on: the agent's own exploring turn runs first, then Kheira's pass, then one test run per skill; model key found (from $KSRC, not shown), sent to Ryzen on stdin for this run only; token cap $CAP${AMODEL:+; model $AMODEL}${APROV:+; provider $APROV}"
  echo "EXPLORE_SCORE plan only (dry run)"; exit 0
fi
[ -d "$GEV" ] || { echo "EXPLORE_SCORE failed: no God's Eye View source at $GEV"; exit 2; }
# A builder that runs a score inside a factory worktree is silent for 15+ min (or longer, waiting for the lock below);
# the factory watchdog then calls it stalled and blocks the card (6 Dec 05:2x, D108g and D108h). A heartbeat line in the
# card's .sf/stderr.log every 2 min is the activity it watches.
if [ -d .sf ]; then
  ( while sleep 120; do echo "[explore-score heartbeat $(date +%H:%M): score run still going or waiting for Ryzen]" >> .sf/stderr.log; done ) &
  HB=$!; trap 'kill $HB 2>/dev/null' EXIT
fi
# one score run at a time: every run uses Ryzen's Chrome on the fixed port 9339, and two at once broke each other (5 Dec 21:20)
exec 9>/tmp/explore-score-ryzen.lock
flock -n 9 || { echo "another score run is going; waiting for it to finish"; flock 9; }
# Cheng 5 Dec ("you are causing a spike in the load"): the app copy was 350 MB, packed and sent on every run through the
# Linux box's network (VirtualBox + Tailscale make each byte cost CPU). Now: graft/ (a code index, not the app) is left out,
# both packs are gzipped, and the app copy is sent only when the app changed (kept on Ryzen under gev-cache/<id>).
[ -n "${RYZEN_USER:-}" ] || { [ -f /home/ngom/.config/kheira/local.env ] && . /home/ngom/.config/kheira/local.env; }   # private settings, not in the repo
: "${RYZEN_USER:?set RYZEN_USER to the WSL user name on Ryzen}"
GSHA=$( { git -C "$GEV" rev-parse HEAD 2>/dev/null; git -C "$GEV" status --porcelain 2>/dev/null; git -C "$GEV" diff 2>/dev/null; } | sha1sum | cut -c1-12)
T1=/tmp/explore-gev-$GSHA.tar.gz; T2=/tmp/explore-repo-$SHA.tar.gz
# the app's source only: never its git history, installed packages, or any .env file (sign-in keys)
if ssh -o BatchMode=yes ryzen "wsl -e test -f /home/$RYZEN_USER/kheira-ci/gev-cache/$GSHA.tar.gz" 2>/dev/null; then echo "app copy $GSHA already on Ryzen, not sent again"; T1=; else
nice -n 19 tar -C "$GEV" --exclude=.git --exclude=graft --exclude=node_modules --exclude='.env' --exclude='.env.*' --exclude=qa-artifacts --exclude=screenshots -czf $T1 . || { echo "EXPLORE_SCORE failed: could not pack the app"; exit 2; }
fi
git -C "$REPO" archive --format=tar HEAD auxiliary bench/explore-score | gzip -1 > $T2 || { echo "EXPLORE_SCORE failed: could not pack Kheira"; exit 2; }
echo "===== $(date +%H:%M:%S) Ryzen explore score $SHA: $MIN min" >> $LIVE
RR=/tmp/explore-run-$SHA.sh; { head -1 "$HERE/remote-run.sh"; echo "GSHA=$GSHA"; tail -n +2 "$HERE/remote-run.sh"; } > $RR
{ [ -z "$T1" ] || scp -q -o BatchMode=yes $T1 ryzen:D:/kheira-ci/gev-$GSHA.tar.gz 2>/dev/null; } && scp -q -o BatchMode=yes $T2 ryzen:D:/kheira-ci/explore-$SHA.tar.gz 2>/dev/null && scp -q -o BatchMode=yes $RR ryzen:D:/kheira-ci/explore-run-$SHA.sh 2>/dev/null || { rm -f $T1 $T2 $RR; echo "EXPLORE_SCORE failed: copy to Ryzen failed"; exit 2; }
rm -f $T1 $T2 $RR
if [ $AGENT = 1 ]; then
  # the key goes in on stdin (first line); the remote script reads it into a shell variable and hands it to the one node process that needs it
  printf '%s\n' "$KEY" | ssh -o BatchMode=yes ryzen "wsl -e bash /mnt/d/kheira-ci/explore-run-$SHA.sh $SHA $MIN --agent $CAP ${AMODEL:-default} ${APROV:-default}" 2>/dev/null | tr -d '\r' | EXPLORE_AGENT_KEY="$KEY" node "$HERE/agent-key.mjs" --scrub-stdin | tee $LOG | grep --line-buffered -E "^\[[0-9:]{8}\] |^EXPLORE_SCORE|^EXPLORE_TOKENS|INSTALL_FAILED|SERVER_FAILED|UNPACK_FAILED" | sed -u "s/^/[$SHA] /" >> $LIVE
else
ssh -o BatchMode=yes ryzen "wsl -e bash /mnt/d/kheira-ci/explore-run-$SHA.sh $SHA $MIN --runs $RUNS" 2>/dev/null | tr -d '\r' | tee $LOG | grep --line-buffered -E "^\[[0-9:]{8}\] |^EXPLORE_SCORE|INSTALL_FAILED|SERVER_FAILED|UNPACK_FAILED" | sed -u "s/^/[$SHA] /" >> $LIVE
fi
KEY=""
ssh -o BatchMode=yes ryzen "del D:\\kheira-ci\\explore-run-$SHA.sh" >/dev/null 2>&1
RES=$(awk '/^EXPLORE_RESULT_BEGIN/{on=1;next} /^EXPLORE_RESULT_END/{on=0} on' $LOG)
if [ -n "$RES" ]; then
  if [ $SAVE = 1 ]; then mkdir -p "$HERE/results"; F="$HERE/results/$(date +%F)-$SHA$([ $AGENT = 1 ] && echo -agent).json"; echo "$RES" > "$F"; echo "saved $F"; fi
  LINE=$(echo "$RES" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s);const one=(r,run,x)=>"EXPLORE_SCORE covers="+r.covers+" working="+r.working+(r.via?" via_tool="+r.via.tool+" via_read="+r.via.read+" via_screen="+r.via.screen+" read_ops="+r.via.keptReads:"")+(run?" run="+run:"")+(x.tried!==undefined?" tried="+x.tried:"")+(x.pressesOnCovered!==undefined&&run>1?" pressesOnCovered="+x.pressesOnCovered:"")+(x.continued&&run>1?" continued="+String(x.continued).replace(/\s+/g,"_"):"");console.log(Array.isArray(r.runs)?r.runs.map(q=>one(q,q.run,q)).join("\n"):one(r,0,r.run||{}))})')
else
  LINE=$(grep -E "^EXPLORE_SCORE|INSTALL_FAILED|SERVER_FAILED|UNPACK_FAILED" $LOG | tail -1)
  LINE="EXPLORE_SCORE failed: ${LINE:-no result (see $LOG)}"
fi
echo "===== $(date +%H:%M:%S) $SHA explore score done" >> $LIVE
echo "$LINE" | tee -a $LIVE
if [ $AGENT = 1 ]; then TOK=$(grep -E "^EXPLORE_TOKENS" $LOG | tail -1); [ -n "$TOK" ] && echo "$TOK" | tee -a $LIVE; fi
