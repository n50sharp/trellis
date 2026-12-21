#!/bin/bash
# v1.4.0 cu17a model gate: the model chosen in Welcome is the only one used. Ryzen only, live, about 2 minutes. README.md has the rules.
#   run.sh                              select the model Welcome shows now once more (nothing changes on the node), then check
#   run.sh --select <provider> <model>  select this one, check, then put the found model back
#   run.sh --check-target               only the Ryzen-only guard, no network
# Exit: 0 PASS, 1 FAIL (each reason is printed), 2 stopped before anything was changed.
# Env: MODEL_GATE_BASE (Ryzen's node URL, required), REGRESS_SSH_HOST (default ryzen), MODEL_GATE_OUT (the folder for result.txt),
#      MODEL_GATE_PROBE (the read-only node probe; selftest.sh puts a fake there), REGRESS_NO_POST=1 (no Telegram lines).
set -u
D=$(dirname "$(readlink -f "$0")")
export REGRESS_SSH_HOST=${REGRESS_SSH_HOST:-ryzen}
BASE=${MODEL_GATE_BASE:-}
[ -n "$BASE" ] || { echo "STOP: set MODEL_GATE_BASE to Ryzen's node URL. Nothing was changed."; exit 2; }
case "${BASE,,} ${REGRESS_SSH_HOST,,}" in
  *effibit*) echo "STOP: this gate runs on Ryzen only; effibit01 is never touched ($BASE, ssh $REGRESS_SSH_HOST). Nothing was changed."; exit 2 ;;
esac
[ "${1:-}" = "--check-target" ] && { echo "target ok: $BASE, ssh $REGRESS_SSH_HOST"; exit 0; }
PROVIDER="" MODEL=""
if [ "${1:-}" = "--select" ]; then PROVIDER=${2:-} MODEL=${3:-}; [ -n "$PROVIDER" ] && [ -n "$MODEL" ] || { echo "usage: run.sh [--select <provider> <model>] | --check-target"; exit 2; }
elif [ $# -gt 0 ]; then echo "usage: run.sh [--select <provider> <model>] | --check-target"; exit 2; fi
if [ -z "${MODEL_GATE_PROBE:-}" ]; then
  export MODEL_GATE_PROBE="$D/probe.sh"
  if pgrep -af 'regress-(desktop|page-chat)/(run\.sh|driver\.py)' | grep -v pgrep; then echo "STOP: another harness is running (above). Nothing was changed."; exit 2; fi
fi
OUT=${MODEL_GATE_OUT:-$HOME/.cache/model-gate/$(date -u +%Y%m%dT%H%M%SZ)}
mkdir -p "$OUT"
post() { bash "$D/../regress-page-chat/post.sh" "[model-gate] $*" >/dev/null; }
post "start on $REGRESS_SSH_HOST: select one model through Welcome, one chat line, one picture question."
python3 -I "$D/gate.py" "$BASE" "$PROVIDER" "$MODEL" 2>&1 | tee "$OUT/result.txt"
RC=${PIPESTATUS[0]}
post "end on $REGRESS_SSH_HOST: $(tail -1 "$OUT/result.txt")"
exit "$RC"
