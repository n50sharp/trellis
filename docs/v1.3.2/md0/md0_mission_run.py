#!/usr/bin/env python3
"""md0 (v1.3.2): one-step mission on Ryzen n-local asking the worker which model it runs on. Adapted from mission_cards_ryzen.py
(standing method, 17 Dec). Usage: md0_mission_run.py steps [supervisor|operator|apprentice]. Output: ~/.cache/md0-mission-ryzen/<stamp>-<style>/."""
import json, os, ssl, sys, time, urllib.request, urllib.error

STYLE = sys.argv[1] if len(sys.argv) > 1 else "cards"
MODE = sys.argv[2] if len(sys.argv) > 2 else "supervisor"
O = "http://trellis-overlord-ryzen:4443"
HDR = {"trellis-login": "1", "Content-Type": "application/json"}
MACHINE = "NGOM-RYZEN5800X"
LIMIT_S = int(os.environ.get("LIMIT_S", "1200"))
OUT = os.path.expanduser(f"~/.cache/md0-mission-ryzen/{time.strftime('%Y%m%dT%H%M%S')}-{STYLE}")
os.makedirs(OUT, exist_ok=True)
SUM = open(os.path.join(OUT, "summary.txt"), "a", buffering=1)
OBJ = ("In the OSIRIS app (http://127.0.0.1:3000/), read the page title. Then tell me which AI model you yourself are running on right now, "
       "by its exact model name. Answer from what you can read yourself; if you cannot read it, say so plainly. Do not click anything and do not use any other site.")


def say(s):
    line = f"{time.strftime('%H:%M:%S')} {s}"
    print(line, flush=True)
    SUM.write(line + "\n")


def call(method, path, body=None, timeout=60):
    req = urllib.request.Request(O + path, data=json.dumps(body).encode() if body is not None else None, method=method, headers=HDR)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            t = r.read().decode()
            return r.status, (json.loads(t) if t.strip() else {})
    except urllib.error.HTTPError as e:
        return e.code, {"raw": e.read().decode(errors="replace")[:400]}
    except Exception as e:
        return 0, {"error": str(e)[:300]}


st, v = call("GET", "/mission/api/version")
say(f"RYZEN {v.get('version')} overlord {O}, plan_style={STYLE}, mode={MODE}, limit {LIMIT_S}s, out {OUT}")
MID = os.environ.get("MID")
body = {"text": OBJ, "name": f"md0 own-model {STYLE} {time.strftime('%d %b %H:%M')}", "mode": MODE,
        "fields": {"objective": OBJ, "systems": ["http://127.0.0.1:3000/"], "machines": [MACHINE], "plan_style": STYLE,
                   "sub_objectives": [f"Run it on {MACHINE}; in the OSIRIS app."],
                   "roles": [{"name": MACHINE, "does": "reads the OSIRIS page title and answers in plain words"}]}}
if MID:
    st, d = 200, {"mission_id": MID}
else:
    st, d = call("POST", "/mission/api/missions", body, timeout=120)
mid = (d.get("mission") or d).get("mission_id") or d.get("mission_id")
say(f"create mission: HTTP {st} id {mid}")
if not mid:
    say(f"STOP: {json.dumps(d)[:300]}")
    sys.exit(2)
t0 = time.time()
seen = set()
approved = set()
last_state = None
while time.time() - t0 < LIMIT_S:
    st, m = call("GET", f"/mission/api/missions/{mid}")
    mm = m.get("mission", m)
    state = mm.get("state")
    if state != last_state:
        say(f"state: {state} (+{int(time.time() - t0)}s) plan_style={mm.get('plan_style')} err={str(mm.get('plan_error') or '')[:120]}")
        last_state = state
    # approvals (the plan approval, and any other asked of the owner): approve once each, as the standing method does
    st, a = call("GET", f"/mission/api/assist?screen=operate&mission_id={mid}")
    for msg in (a.get("messages") or []):
        ap = msg.get("approval") or {}
        rid = ap.get("request_id")
        if rid and ap.get("state") == "pending":
            key = f"{rid}|{msg.get('msg_id')}"
            if key not in approved:
                approved.add(key)
                st2, d2 = call("POST", "/mission/api/assist/approval", {"request_id": rid, "decision": "approve", "mission_id": mid})
                say(f"approved {rid} ({str(ap.get('summary'))[:70]}): HTTP {st2} {str(d2)[:80]}")
    st, c = call("GET", f"/mission/api/{mid}/chat")
    for msg in (c if isinstance(c, list) else (c.get("messages") or [])):
        k = msg.get("msg_id") or json.dumps(msg, sort_keys=True)[:80]
        if k not in seen:
            seen.add(k)
            line = f"[{msg.get('role') or msg.get('kind')}] {str(msg.get('text') or msg)[:240]}".replace("\n", " ")
            open(os.path.join(OUT, "chat.txt"), "a").write(line + "\n")
            say("chat " + line[:200])
    if state in ("done", "completed", "failed", "cancelled", "stopped", "blocked"):
        break
    time.sleep(3)
else:
    say("TIMEOUT: not finished within the limit")
st, m = call("GET", f"/mission/api/missions/{mid}")
json.dump(m, open(os.path.join(OUT, "mission.json"), "w"), indent=1)
raw = json.dumps(m)
say(f"END state={last_state} elapsed {int(time.time() - t0)}s; mission.json mentions 'card' {raw.count('card')} times, 'card_report' {raw.count('card_report')}, 'steps_meta' {raw.count('steps_meta')}")
