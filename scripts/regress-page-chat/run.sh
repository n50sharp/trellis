#!/bin/bash
# K48 (t_298a282c): the standing page-chat regression for Kheira upgrades. README.md in this folder has the pass criteria (with
# their K43/K47 sources), how to run it after release-deploy and how to read a FAIL.
#   run.sh                  precheck, the 12 requests of requests.tsv in the page chat as shown, read-only reads, ONE table, PASS/FAIL.
#                           OSIRIS is the owner's attached tab when there is one, else a pane this run opens in Kheira's own browser
#                           on the node and closes at the end (inner_pane.py).
#   run.sh --owner          only the owner's attached tab (no tab: exit 2).   run.sh --inner  only the inner pane (tab attached: exit 2).
#   run.sh --restart-check  K45 only: watch for ONE node restart (the owner approves and does it, or release-deploy does), then check
#                           the page chat shows its previous session and last messages. This script never restarts anything.
# Exit: 0 PASS, 1 FAIL, 2 stopped before sending (tab not attached / add-on needs Reload / inner pane not loaded / turn running / node not answering).
# Env: REGRESS_BASE (required: the address of the Kheira page), REGRESS_OUT (default ~/.cache/regress-page-chat/<UTC stamp>),
#      REGRESS_KEEP=1 keeps the decrypted session/audit copies (deleted by default), REGRESS_NO_POST=1 (no Telegram lines),
#      REGRESS_INNER_TIMEOUT (default 60 s, each for the new pane to show and for OSIRIS to load in it),
#      and the ssh settings of remote.sh (REGRESS_SSH_HOST, REGRESS_SSH_KEY, REGRESS_SSH_USER).
set -u
D=$(dirname "$(readlink -f "$0")")
BASE=${REGRESS_BASE:?set REGRESS_BASE to the address of the Kheira page}
HOSTNAME_SHOWN=${REGRESS_SSH_HOST:-effibit01}
OUT=${REGRESS_OUT:-$HOME/.cache/regress-page-chat/$(date -u +%Y%m%dT%H%M%SZ)}
mkdir -p "$OUT"
say() { echo "$*"; }
post() { bash "$D/post.sh" "[regress-page-chat] $*" >/dev/null; }
jget() { curl -s --max-time 20 "$BASE$1"; }

# ------------------------------------------------------------------ precheck (read-only; the owner's browser is never touched)
VER_JSON=$(jget /mission/api/version)
VER=$(echo "$VER_JSON" | python3 -I -c 'import json,sys;print(json.load(sys.stdin).get("version",""))' 2>/dev/null)
if [ -z "$VER" ]; then say "STOP: $BASE/mission/api/version does not answer. Is the node up?"; exit 2; fi
PANES=$(jget /mission/api/minion/panes)
TAB=$(echo "$PANES" | python3 -I -c '
import json, sys
d = json.load(sys.stdin); ver = sys.argv[1]
tabs = [p for p in d.get("panes", []) if p.get("source") == "browser_ext" and "OSIRIS" in (p.get("title") or "")]
if not tabs: print("NOTAB"); sys.exit()
p = tabs[0]
if p.get("ext_version") != ver: print("RELOAD %s %s" % (p["pane_id"], p.get("ext_version"))); sys.exit()
print("OK %s %s %s/%s" % (p["pane_id"], p.get("ext_version"), (p.get("lease") or {}).get("state"), (p.get("lease") or {}).get("holder")))
' "$VER" 2>/dev/null)
PICK=auto
case "${1:-}" in --inner) PICK=inner ;; --owner|--restart-check) PICK=owner ;; esac
MODE=owner
case "$PICK:$TAB" in
  inner:OK*|inner:RELOAD*) read -r _ TAB_ID _ <<< "$TAB"
    say "STOP: --inner, but an OSIRIS tab is attached on $HOSTNAME_SHOWN ($TAB_ID). The page chat picks its tab itself, so the requests could act on that tab. Detach it, or run without --inner."; exit 2 ;;
  *:OK*) ;;
  *:RELOAD*) say "STOP: the OSIRIS tab runs add-on ${TAB##* } but the node is $VER. Ask the owner to press Reload on the add-on, then run again."; exit 2 ;;
  owner:*) say "STOP: no OSIRIS tab is attached on $HOSTNAME_SHOWN. Ask the owner to open OSIRIS and attach the tab with the add-on, then run again."; exit 2 ;;
  *:NOTAB) MODE=inner ;;
  *) say "STOP: $BASE/mission/api/minion/panes does not answer, so it is not known whether an OSIRIS tab is attached."; exit 2 ;;
esac
ASSIST=$(jget /mission/api/assist)
SID=$(echo "$ASSIST" | python3 -I -c 'import json,sys;print(json.load(sys.stdin).get("session_id") or "")' 2>/dev/null)

# Inner mode: whatever ends this script, the pane it opened (the id in pane.txt) is closed, once. Owner mode closes nothing.
CLOSED=0 CLOSE_NOTE=""
close_pane() {
  [ "$MODE" = inner ] && [ "$CLOSED" = 0 ] || return 0
  CLOSED=1
  trap '' INT TERM
  local out
  out=$(python3 -I "$D/inner_pane.py" close "$BASE" "$OUT") || CLOSE_NOTE=" | $out"
  [ -z "$out" ] || say "$out"
  trap 'exit 130' INT; trap 'exit 143' TERM
}
if [ "$MODE" = inner ]; then
  rm -f "$OUT/pane.txt"   # never close an id left by an earlier run in the same REGRESS_OUT
  trap close_pane EXIT; trap 'exit 130' INT; trap 'exit 143' TERM
  python3 -I "$D/inner_pane.py" open "$BASE" "$OUT" || exit 2
  python3 -I "$D/inner_pane.py" wait "$BASE" "$OUT" || exit 2
  PANE=$(cat "$OUT/pane.txt")
  WHERE="inner pane $PANE"
  BROWSER="browser: inner pane $PANE (opened by this run, closed at the end)"
else
  WHERE="tab ${TAB#OK }"
  read -r _ TAB_ID TAB_EXT _ <<< "$TAB"
  BROWSER="browser: owner tab $TAB_ID ext $TAB_EXT"
fi
say "node $BASE version $VER | $WHERE | page chat session ${SID:-?} | out $OUT"
say "$BROWSER"

# ------------------------------------------------------------------ K45: restart check (optional, separate)
if [ "${1:-}" = "--restart-check" ]; then
  echo "$ASSIST" > "$OUT/assist-before.json"
  A0=$(bash "$D/remote.sh" auxstart | head -1)
  [ -n "$A0" ] || { say "STOP: could not read the aux-node start time over ssh."; exit 2; }
  post "K45 restart check on $HOSTNAME_SHOWN $VER: connected (ssh, read-only). aux-node started $A0, page chat $SID. Waiting for ONE owner-approved restart (up to 30 min)."
  say "aux-node started $A0. Waiting up to 30 min for one restart (owner-approved, or release-deploy). This script does not restart anything."
  A1=$A0
  for _ in $(seq 1 180); do
    sleep 10
    A1=$(bash "$D/remote.sh" auxstart 2>/dev/null | head -1)
    [ -n "$A1" ] && [ "$A1" != "$A0" ] && break
  done
  [ "$A1" != "$A0" ] && [ -n "$A1" ] || { say "FAIL: no restart seen in 30 min (aux-node still started $A0)."; exit 1; }
  for _ in $(seq 1 60); do jget /mission/api/assist > "$OUT/assist-after.json"; grep -q session_id "$OUT/assist-after.json" && break; sleep 5; done
  python3 -I - "$OUT/assist-before.json" "$OUT/assist-after.json" "$A0" "$A1" <<'EOF'
import json, sys
b, a = (json.load(open(p)) for p in sys.argv[1:3])
last = [m.get("text", "") for m in (b.get("messages") or [])][-3:]
now = [m.get("text", "") for m in (a.get("messages") or [])]
ok_sid = a.get("session_id") == b.get("session_id")
ok_msgs = bool(last) and all(t in now for t in last)
print(f"restart: aux-node {sys.argv[3]} -> {sys.argv[4]}")
print(f"  {'pass' if ok_sid else 'FAIL'}  session after restart: {a.get('session_id')} (before {b.get('session_id')})")
print(f"  {'pass' if ok_msgs else 'FAIL'}  last {len(last)} messages shown again: {sum(t in now for t in last)}/{len(last)} (messages now {len(now)})")
print("PASS" if ok_sid and ok_msgs else "FAIL")
sys.exit(0 if ok_sid and ok_msgs else 1)
EOF
  RC=$?; post "K45 restart check on $HOSTNAME_SHOWN: $([ $RC = 0 ] && echo PASS || echo FAIL) (aux-node $A0 -> $A1)."; exit $RC
fi

# ------------------------------------------------------------------ the 12 requests, one at a time, in the session as shown
STARTED=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
post "start on $HOSTNAME_SHOWN $VER: 12 requests in page chat $SID (no New chat), $WHERE. Out: $OUT"
python3 -I - "$D/requests.tsv" "$OUT/plan.json" "$STARTED" "$SID" <<'EOF'
import json, sys
turns = []
for line in open(sys.argv[1], encoding="utf-8"):
    if line.strip():
        label, kind, places, text = line.rstrip("\n").split("\t")
        turns.append({"label": label, "kind": kind, "places": places.split(","), "text": text})
json.dump({"started_at": sys.argv[3], "session": sys.argv[4], "turns": turns}, open(sys.argv[2], "w"), indent=1)
EOF
SENT=0
while IFS=$'\t' read -r L KIND PLACES TEXT; do
  [ -n "$L" ] || continue
  if [ "$MODE" = inner ] && ! WHY=$(python3 -I "$D/inner_pane.py" check "$BASE" "$OUT" </dev/null); then
    if [ "$SENT" = 0 ]; then say "STOP: $WHY Nothing was sent."; RC=2; else say "FAIL: $WHY Stopped before $L, after $SENT of 12 requests."; RC=1; fi
    close_pane
    post "end on $HOSTNAME_SHOWN $VER: stopped before $L, $SENT of 12 requests sent: $WHY | $BROWSER$CLOSE_NOTE"
    exit $RC
  fi
  SENT=$((SENT + 1))
  say "$(date -u +%T) $L: $TEXT"
  python3 -I "$D/driver.py" "$BASE" "$OUT" "$L" "$TEXT" | tee -a "$OUT/driver.log"
  TID=$(bash "$D/remote.sh" node "$D/ledger.mjs" last "$SID" | grep '^{' | tail -1)
  echo "$L $TID" >> "$OUT/turn-ids.txt"
  sleep 5
done < "$D/requests.tsv"

# ------------------------------------------------------------------ read-only reads over ssh, then the table
post "12 turns sent on $HOSTNAME_SHOWN; connected over ssh (read-only: ledger sizes, guard notices, stored session) for the analysis."
say "connected to $HOSTNAME_SHOWN over ssh (read-only) for the ledger, guard notices and stored session"
python3 -I - "$OUT/plan.json" "$OUT/turn-ids.txt" <<'EOF'
import json, sys
plan = json.load(open(sys.argv[1]))
ids = {}
for line in open(sys.argv[2]):
    label, _, rest = line.partition(" ")
    try: ids[label] = json.loads(rest).get("turn_id")
    except ValueError: ids[label] = None
for t in plan["turns"]: t["turn_id"] = ids.get(t["label"])
json.dump(plan, open(sys.argv[1], "w"), indent=1)
EOF
IDS=$(python3 -I -c 'import json,sys;print(" ".join(t["turn_id"] or "none" for t in json.load(open(sys.argv[1]))["turns"]))' "$OUT/plan.json")
# shellcheck disable=SC2086
bash "$D/remote.sh" node "$D/ledger.mjs" turns $IDS > "$OUT/ledger.jsonl"
bash "$D/remote.sh" audit "$STARTED" > "$OUT/guards.json"
bash "$D/remote.sh" session "$SID" 900 > "$OUT/session.json"
{ echo "$BROWSER"; python3 -I "$D/analyse.py" "$OUT"; } | tee "$OUT/result.txt"
RC=${PIPESTATUS[0]}
close_pane
[ "${REGRESS_KEEP:-0}" = 1 ] || rm -f "$OUT/session.json" "$OUT/guards.json"   # decrypted copies: not kept by default
post "end on $HOSTNAME_SHOWN $VER: $(tail -1 "$OUT/result.txt") | $(grep -c '^  FAIL' "$OUT/result.txt") failed criteria | $BROWSER$CLOSE_NOTE | result $OUT/result.txt"
exit $RC
