#!/usr/bin/env python3
"""k62a (card t_cb0ba0d4): the same 4 asks to the Overlord chat and to the mission worker on Ryzen, each twice.

Test harness only (no product code). Ryzen has no minion page chat (role overlord only), so the "minion side" is the mission worker
of the main machine (n-local, agent "overlord", fleet.ts selfAgent). Standing method (Cheng 17 Dec): OSIRIS on
http://127.0.0.1:3000/ in the owner's Edge with the add-on attached.

  Overlord chat: one tab opened with open-app real_browser:true (closed at the end), then each ask through
                 ~/.hermes/scripts/trellis/driver_ryzen.py (POST /mission/api/assist?screen=operate, never New chat).
  Mission:       POST /mission/api/missions (plan_style steps, the objective = the ask), approvals answered once each as
                 mission_cards_ryzen.py does, polled to an end state; stopped with POST /mission/api/<id>/stop at LIMIT_S.

Usage: run_k62a.py <out-dir> [overlord|mission|both]   Env: ONLY="A1 A3" to run some asks, ROUNDS=2, LIMIT_S=900.
"""
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

O = "http://trellis-overlord-ryzen:4443"
HDR = {"trellis-login": "1", "Content-Type": "application/json", "Accept": "application/json"}
MACHINE = "NGOM-RYZEN5800X"
OSIRIS = "http://127.0.0.1:3000/"
DRIVER = os.path.expanduser("~/.hermes/scripts/trellis/driver_ryzen.py")
OUT = sys.argv[1]
WHICH = sys.argv[2] if len(sys.argv) > 2 else "both"
ROUNDS = int(os.environ.get("ROUNDS", "2"))
LIMIT_S = int(os.environ.get("LIMIT_S", "900"))
ONLY = os.environ.get("ONLY", "").split()
os.makedirs(OUT, exist_ok=True)
SUM = open(os.path.join(OUT, "summary.txt"), "a", buffering=1, encoding="utf-8")

ASKS = [
    ("A1", "route", True, "Route Marina Bay Sands to Sentosa in OSIRIS (http://127.0.0.1:3000/) and report the fastest driving route: "
     "its minutes and kilometres exactly as the OSIRIS page shows them. Do not use any other site."),
    ("A2", "route", True, "Route Changi Airport to Orchard Road in OSIRIS (http://127.0.0.1:3000/) and report the driving route: "
     "its minutes and kilometres exactly as the OSIRIS page shows them. Do not use any other site."),
    ("A3", "place", True, "Search OSIRIS (http://127.0.0.1:3000/) for Gardens by the Bay and tell me what the page shows about that "
     "place. Do not use any other site."),
    ("A4", "plain", False, "Compare driving, cycling and walking for a 5 km trip in a city: time, cost and effort."),
]


def utc():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def say(s):
    line = f"{utc()} {s}"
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
    except Exception as e:  # network trouble is logged, the run goes on
        return 0, {"error": str(e)[:300]}


def tabs():
    st, b = call("GET", "/mission/api/browser/status")
    return {t["pane_id"]: t for t in (b.get("tabs") or [])} if st == 200 else {}


def close_tab(pane_id, why):
    st, d = call("POST", "/mission/api/missions/_none/close-app", {"node_id": "overlord", "pane_id": pane_id}, timeout=60)
    say(f"close-app {pane_id} ({why}): HTTP {st} {json.dumps(d)[:160]}")


def overlord_side():
    before = set(tabs())
    st, d = call("POST", "/mission/api/missions/_none/open-app", {"node_id": "overlord", "url": OSIRIS, "real_browser": True, "allow": True}, timeout=120)
    pane = d.get("pane_id")
    say(f"overlord: open-app HTTP {st} pane {pane} opened_in {d.get('opened_in')}")
    time.sleep(8)
    try:
        for rnd in range(1, ROUNDS + 1):
            for key, kind, _app, text in ASKS:
                if ONLY and key not in ONLY:
                    continue
                label = f"O-{key}-r{rnd}"
                say(f"{label} send: {text}")
                t0 = time.time()
                r = subprocess.run([sys.executable, "-I", DRIVER, O, OUT, label, text], capture_output=True, text=True, timeout=3700)
                say(f"{label} end after {time.time() - t0:.1f}s: {r.stdout.strip()[-300:]} {r.stderr.strip()[-200:]}")
                time.sleep(5)
    finally:
        for p in set(tabs()) - before:
            close_tab(p, "opened by k62a overlord side")


def mission_once(label, text, app):
    fields = {"objective": text, "machines": [MACHINE], "plan_style": "steps"}
    if app:
        fields.update({"systems": [OSIRIS], "sub_objectives": [f"Run it on {MACHINE}, in the OSIRIS app."],
                       "roles": [{"name": MACHINE, "does": "runs the OSIRIS app"}]})
    body = {"text": text, "name": f"k62a {label}", "mode": "supervisor", "fields": fields}
    before = set(tabs())
    st, d = call("POST", "/mission/api/missions", body, timeout=120)
    mid = (d.get("mission") or d).get("mission_id") or d.get("mission_id")
    say(f"{label} create: HTTP {st} id {mid}")
    if not mid:
        say(f"{label} STOP: {json.dumps(d)[:300]}")
        return
    t0 = time.time()
    rec = open(os.path.join(OUT, f"{label}.jsonl"), "a", buffering=1, encoding="utf-8")
    rec.write(json.dumps({"t": utc(), "kind": "created", "mission_id": mid, "body": body}) + "\n")
    seen, approved, last, end = set(), set(), None, None
    while time.time() - t0 < LIMIT_S:
        st, m = call("GET", f"/mission/api/missions/{mid}")
        mm = m.get("mission", m)
        state = mm.get("state")
        if state != last:
            say(f"{label} state {state} (+{int(time.time() - t0)}s) mode={mm.get('mode')}")
            rec.write(json.dumps({"t": utc(), "kind": "state", "state": state, "elapsed_s": round(time.time() - t0, 1)}) + "\n")
            last = state
        st, a = call("GET", f"/mission/api/assist?screen=operate&mission_id={mid}")
        for msg in a.get("messages") or []:
            ap = msg.get("approval") or {}
            rid = ap.get("request_id")
            if rid and ap.get("state") == "pending" and f"{rid}|{msg.get('msg_id')}" not in approved:
                approved.add(f"{rid}|{msg.get('msg_id')}")
                st2, d2 = call("POST", "/mission/api/assist/approval", {"request_id": rid, "decision": "approve", "mission_id": mid})
                say(f"{label} approved {rid} ({str(ap.get('summary'))[:70]}): HTTP {st2}")
                rec.write(json.dumps({"t": utc(), "kind": "approved", "request_id": rid, "summary": ap.get("summary"), "status": st2}) + "\n")
        st, c = call("GET", f"/mission/api/{mid}/chat")
        for msg in (c if isinstance(c, list) else (c.get("messages") or [])):
            k = msg.get("msg_id") or json.dumps(msg, sort_keys=True)[:120]
            if k not in seen:
                seen.add(k)
                rec.write(json.dumps({"t": utc(), "kind": "msg", "msg": msg}, ensure_ascii=False) + "\n")
        if state in ("done", "completed", "failed", "cancelled", "stopped", "blocked"):
            end = state
            break
        time.sleep(3)
    if end is None:
        st, d = call("POST", f"/mission/api/{mid}/stop", {})
        say(f"{label} LIMIT {LIMIT_S}s reached: POST /mission/api/{mid}/stop HTTP {st}")
        time.sleep(10)
    st, m = call("GET", f"/mission/api/missions/{mid}")
    json.dump(m, open(os.path.join(OUT, f"{label}.mission.json"), "w"), indent=1)
    st, c = call("GET", f"/mission/api/{mid}/chat")
    json.dump(c, open(os.path.join(OUT, f"{label}.chat.json"), "w"), indent=1, ensure_ascii=False)
    rec.write(json.dumps({"t": utc(), "kind": "end", "state": end or "stopped-at-limit", "elapsed_s": round(time.time() - t0, 1)}) + "\n")
    say(f"{label} END state={end or 'stopped-at-limit'} after {int(time.time() - t0)}s")
    for p in set(tabs()) - before:
        close_tab(p, f"opened by {label}")


def mission_side():
    for rnd in range(1, ROUNDS + 1):
        for key, _kind, app, text in ASKS:
            if ONLY and key not in ONLY:
                continue
            mission_once(f"M-{key}-r{rnd}", text, app)
            time.sleep(5)


say(f"k62a start: {WHICH}, rounds {ROUNDS}, limit {LIMIT_S}s, out {OUT}")
st, v = call("GET", "/mission/api/version")
say(f"version HTTP {st}: {json.dumps(v)}")
if WHICH in ("overlord", "both"):
    overlord_side()
if WHICH in ("mission", "both"):
    mission_side()
say("k62a end")
