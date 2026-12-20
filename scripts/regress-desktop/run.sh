#!/bin/bash
# v1.4.0 cu12a desktop regression (design docs/v1.4.0/cu0-computer-use-design.md section 8 items 3 and 4), Ryzen only.
# Structure from scripts/regress-page-chat/run.sh. See README.md before a live run.
#   run.sh --model <model id> [--only n1,k2,...] [--seed <n>]   the 6 Notepad/Calculator requests, 5 pictures, 1 control
#   run.sh --check-target                                       the Ryzen-only guard, no network (selftest.py uses it)
# Exit: 0 PASS, 1 FAIL, 2 stopped before or while sending (a STOP: line says why).
# Env: REGRESS_BASE (Ryzen's node URL, required), REGRESS_SSH_HOST (default ryzen), REGRESS_MACHINE (the machine name the
#      planner matches, e.g. NGOM-RYZEN5800X, not "overlord"), REGRESS_OUT, REGRESS_SCRATCH,
#      REGRESS_PLAN_TIMEOUT (seconds to wait for planned, default 120 s), REGRESS_TIMEOUT (per mission after planning, default 420 s).
set -u
D=$(dirname "$(readlink -f "$0")")
MODEL="" ONLY="" SEED="" CHECK=0
while [ $# -gt 0 ]; do
  case "$1" in
    --model) MODEL=${2:-}; shift 2 ;;
    --only) ONLY=${2:-}; shift 2 ;;
    --seed) SEED=${2:-}; shift 2 ;;
    --check-target) CHECK=1; shift ;;
    *) echo "usage: run.sh --model <id> [--only l1,l2] [--seed n] | --check-target"; exit 2 ;;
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
if [ -z "$MODEL" ]; then echo "STOP: --model <id> is required (the model this run is meant to use; the harness records it and the checker fails a run that used another)."; exit 2; fi

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
SLUG=$(printf '%s' "$MODEL" | tr -c 'A-Za-z0-9.-' '_')
OUT=${REGRESS_OUT:-$HOME/.cache/regress-desktop/$STAMP-$SLUG}
export REGRESS_SCRATCH=${REGRESS_SCRATCH:-"C:\\Users\\Public\\regress-desktop-$STAMP"}
mkdir -p "$OUT/pics"
echo "regress-desktop: model $MODEL, node $BASE, out $OUT"
echo "NOTE: the harness never changes a model. The node must already run missions on $MODEL (see README: test profile)."

python3 -I "$D/driver.py" preflight "$BASE" "$OUT" || exit 2
APPS=$(bash "$D/remote.sh" apps) || { echo "STOP: ssh $REGRESS_SSH_HOST did not answer. Nothing was sent."; exit 2; }
echo "$APPS"
if echo "$APPS" | grep -q "NOT INSTALLED"; then echo "STOP: an app is NOT INSTALLED on $REGRESS_SSH_HOST; nothing is installed by this script. Nothing was sent."; exit 2; fi

LABELS=$(grep -v '^#' "$D/requests.tsv" | cut -f1)
[ -n "$ONLY" ] && LABELS=$(printf '%s\n' $LABELS | grep -xF -f <(tr ',' '\n' <<<"$ONLY"))

# ---- plan and pictures (the word and colours never travel in a prompt) ----
python3 -I - "$D" "$OUT" "$MODEL" "${SEED:-}" <<'PY' || exit 2
import importlib.util, json, os, sys
d, out, model, seed = sys.argv[1:5]
spec = importlib.util.spec_from_file_location("picture", os.path.join(d, "picture.py")); pic = importlib.util.module_from_spec(spec); spec.loader.exec_module(pic)
labels = [l.split("\t")[0] for l in open(os.path.join(d, "requests.tsv"), encoding="utf-8") if l.strip() and not l.startswith("#") and l.split("\t")[2] in ("picture", "control")]
plan = {"model_asked": model, "word": "KHEIRA-1214", "pictures": pic.make_plan(labels, int(seed) if seed else None)}
plan["images"] = pic.write_set(os.path.join(out, "pics"), plan)
json.dump(plan, open(os.path.join(out, "plan.json"), "w"), indent=1)
PY

cleanup() { bash "$D/remote.sh" rmscratch "$REGRESS_SCRATCH" >/dev/null 2>&1 && echo "scratch folder $REGRESS_SCRATCH removed"; }
trap cleanup EXIT
bash "$D/remote.sh" mkscratch "$REGRESS_SCRATCH" >/dev/null || { echo "STOP: could not make $REGRESS_SCRATCH. Nothing was sent."; exit 2; }
for f in "$OUT"/pics/*.bmp; do bash "$D/remote.sh" put "$f" "$REGRESS_SCRATCH" >/dev/null || { echo "STOP: could not copy $f. Nothing was sent."; exit 2; }; done

for L in $LABELS; do
  python3 -I "$D/driver.py" run "$BASE" "$OUT" "$L" || { echo "STOP: request $L could not be sent; the rest are skipped."; break; }
done

python3 -I "$D/analyse.py" "$OUT"
