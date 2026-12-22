#!/bin/bash
# v1.4.0 cu12a desktop regression, through the Overlord chat with owner-opened apps since cu12e (design docs/v1.4.0/cu0-computer-use-design.md section 8 items 3 and 4), Ryzen only.
# Structure from scripts/regress-page-chat/run.sh. See README.md before a live run.
#   run.sh --model <model id> [--set desktop|apps] [--only n1,k2,...] [--seed <n>] [--dry-run]
#       --set desktop (default)  requests.tsv: the 6 Notepad/Calculator requests, 5 pictures, 1 control
#       --set apps               requests_apps.tsv: Google Earth x3, Excel x3, two code-mode requests (g1 g2 g3 x1 x2 x3 m1 m2);
#                                no picture plan and no control row
#       An app that is NOT INSTALLED, or that open-app itself cannot start, skips only its own requests (NOT_RUN, so the run FAILs); the rest run.
#       When the model stops answering (for example 402) the run ends there: every later request would fail the same way.
#       Every STOP and SKIP line is also kept in <out>/stops.txt
#       Before the first request it FORCE-CLOSES Notepad, Calculator, Excel, Google Earth Pro and Paint on the machine (owner, 21 Dec 2026):
#       unsaved text in them is discarded, never saved
#       --dry-run                the guards, then print the set, the request file and the labels; sends and makes nothing
#   run.sh --check-target                                       the Ryzen-only guard, no network (selftest.py uses it)
# Exit: 0 PASS, 1 FAIL, 2 stopped before or while sending (a STOP: line says why).
# Env: REGRESS_BASE (Ryzen's node URL, required), REGRESS_SSH_HOST (default ryzen), REGRESS_MACHINE (the node id open-app names,
#      default overlord), REGRESS_OUT, REGRESS_SCRATCH, REGRESS_IDLE_WAIT (seconds to wait for an idle chat, default 1200 s).
#      The chat's own stop is pressed only after 9 minutes with no new step or message; never a fleet-wide stop.
set -u
D=$(dirname "$(readlink -f "$0")")
MODEL="" ONLY="" SEED="" CHECK=0 SET=desktop DRY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --model) MODEL=${2:-}; shift 2 ;;
    --only) ONLY=${2:-}; shift 2 ;;
    --seed) SEED=${2:-}; shift 2 ;;
    --set) SET=${2:-}; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    --check-target) CHECK=1; shift ;;
    *) echo "usage: run.sh --model <id> [--set desktop|apps] [--only l1,l2] [--seed n] [--dry-run] | --check-target"; exit 2 ;;
  esac
done

# ---- the Ryzen-only guard: before anything touches the network ----
BASE=${REGRESS_BASE:-}
export REGRESS_SSH_HOST=${REGRESS_SSH_HOST:-ryzen}
if [ -z "$BASE" ]; then echo "STOP: set REGRESS_BASE to Ryzen's node URL. Nothing was sent."; exit 2; fi
case "$BASE $REGRESS_SSH_HOST" in
  *effibit*) echo "STOP: this regression runs on Ryzen only; effibit01 is never touched (REGRESS_BASE=$BASE, REGRESS_SSH_HOST=$REGRESS_SSH_HOST). Nothing was sent."; exit 2 ;;
esac
if [ "$CHECK" = 1 ]; then echo "target ok: $BASE, ssh $REGRESS_SSH_HOST"; exit 0; fi
case "$SET" in
  desktop) REQ="$D/requests.tsv" ;;
  apps)    REQ="$D/requests_apps.tsv" ;;
  *) echo "STOP: unknown --set '$SET'. The sets are: desktop (requests.tsv) and apps (requests_apps.tsv). Nothing was sent."; exit 2 ;;
esac
if [ -z "$MODEL" ]; then echo "STOP: --model <id> is required (the model this run is meant to use; the harness records it and the checker fails a run that used another)."; exit 2; fi

# ---- the labels of this set (local, before any network): --only keeps some of them ----
LABELS=$(grep -v '^#' "$REQ" | cut -f1)
if [ -n "$ONLY" ]; then
  for L in $(tr ',' ' ' <<<"$ONLY"); do
    printf '%s\n' $LABELS | grep -qxF "$L" || { echo "STOP: --only $L is not a request of the $SET set ($(basename "$REQ")): $(echo $LABELS). Nothing was sent."; exit 2; }
  done
  LABELS=$(printf '%s\n' $LABELS | grep -xF -f <(tr ',' '\n' <<<"$ONLY"))
fi
if [ "$DRY" = 1 ]; then
  echo "set: $SET"; echo "requests: $REQ"; echo "labels: $(echo $LABELS)"
  echo "dry run: the guards passed; nothing was sent and nothing was made (no ssh, no node call, no scratch folder)."; exit 0
fi

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
SLUG=$(printf '%s' "$MODEL" | tr -c 'A-Za-z0-9.-' '_')
OUT=${REGRESS_OUT:-$HOME/.cache/regress-desktop/$STAMP-$SLUG}
export REGRESS_SCRATCH=${REGRESS_SCRATCH:-"C:\\Users\\Public\\regress-desktop-$STAMP"}
mkdir -p "$OUT/pics"
say() { echo "$1" | tee -a "$OUT/stops.txt"; }  # a STOP or SKIP line, on the screen and kept with the run
echo "regress-desktop: model $MODEL, node $BASE, out $OUT"
echo "NOTE: the harness never changes a model or a setting. The Overlord chat must already run on $MODEL (see README: The model of a run)."

PRE=$(python3 -I "$D/driver.py" preflight "$BASE" "$OUT") || { say "$PRE"; exit 2; }
echo "$PRE"
APPS=$(bash "$D/remote.sh" apps) || { say "STOP: ssh $REGRESS_SSH_HOST did not answer. Nothing was sent."; exit 2; }
echo "$APPS"
# only the apps of the requests that will run are needed; an app that cannot start skips its own requests and no other
RUN=""
for A in $(for L in $LABELS; do awk -F'\t' -v l="$L" '$1 == l { print $2 }' "$REQ"; done | awk '!seen[$0]++'); do
  MINE=$(for L in $LABELS; do awk -F'\t' -v l="$L" -v a="$A" '$1 == l && $2 == a { print $1 }' "$REQ"; done)
  if grep -q "^$A yes" <<<"$APPS"; then RUN="$RUN $MINE"; continue; fi
  EXE=$(sed -n "s/^$A NOT FOUND BY OPEN-APP: //p" <<<"$APPS")
  if [ -n "$EXE" ]; then WHY="open-app cannot start ${A^} on this machine: it does not find $EXE (${A^} may well be installed)"
  else WHY="$A is NOT INSTALLED on $REGRESS_SSH_HOST; nothing is installed by this script"; fi
  say "SKIP: $WHY. Not run: $(echo $MINE)"
  python3 -I "$D/driver.py" notrun "$OUT" "$WHY" $MINE
done
if [ -z "$RUN" ]; then say "STOP: none of the chosen requests has an app that can start. Nothing was closed and nothing was sent."; exit 2; fi
LABELS=$(printf '%s\n' $LABELS | grep -xF -f <(printf '%s\n' $RUN))

# ---- plan and pictures (the word and colours never travel in a prompt) ----
python3 -I - "$D" "$OUT" "$MODEL" "${SEED:-}" "$REQ" <<'PY' || exit 2
import importlib.util, json, os, sys
d, out, model, seed, req = sys.argv[1:6]
spec = importlib.util.spec_from_file_location("picture", os.path.join(d, "picture.py")); pic = importlib.util.module_from_spec(spec); spec.loader.exec_module(pic)
labels = [l.split("\t")[0] for l in open(req, encoding="utf-8") if l.strip() and not l.startswith("#") and l.split("\t")[2] in ("picture", "control")]
# a set with no picture or control row (apps) has no picture plan and no picture to copy
plan = {"model_asked": model, "word": "KHEIRA-1214", "pictures": pic.make_plan(labels, int(seed) if seed else None) if labels else {}}
plan["images"] = pic.write_set(os.path.join(out, "pics"), plan) if labels else {}
json.dump(plan, open(os.path.join(out, "plan.json"), "w"), indent=1)
PY

cleanup() { bash "$D/remote.sh" rmscratch "$REGRESS_SCRATCH" >/dev/null 2>&1 && echo "scratch folder $REGRESS_SCRATCH removed"; }
trap cleanup EXIT
bash "$D/remote.sh" mkscratch "$REGRESS_SCRATCH" >/dev/null || { say "STOP: could not make $REGRESS_SCRATCH. Nothing was sent."; exit 2; }
for f in "$OUT"/pics/*.bmp; do [ -e "$f" ] || continue; bash "$D/remote.sh" put "$f" "$REGRESS_SCRATCH" >/dev/null || { say "STOP: could not copy $f. Nothing was sent."; exit 2; }; done

# ---- the owner's rule (21 Dec 2026): before any run, force-close every app the run may open; unsaved text is discarded, never saved ----
FORCED=$(bash "$D/remote.sh" forceclose); RC=$?
echo "force-close on $REGRESS_SSH_HOST: $FORCED"
if [ $RC -ne 0 ]; then say "STOP: an app could not be force-closed on $REGRESS_SSH_HOST. Nothing was sent."; exit 2; fi

END=""  # why the run ended early; the requests after that are NOT_RUN
for L in $LABELS; do
  if [ -n "$END" ]; then python3 -I "$D/driver.py" notrun "$OUT" "$END" "$L"; continue; fi
  if ! python3 -I "$D/driver.py" run "$BASE" "$OUT" "$L" "$REQ"; then END="request $L could not be run"
  elif python3 -I "$D/analyse.py" --model-stopped "$OUT/$L.json"; then END="the model stopped answering at $L (not a product miss), so every later request would fail the same way"; fi
  [ -n "$END" ] && say "STOP: $END; the rest are skipped."
done

python3 -I "$D/analyse.py" "$OUT" "$REQ"; RC=$?
python3 -I "$D/driver.py" leftcheck "$OUT" || RC=1
exit $RC
