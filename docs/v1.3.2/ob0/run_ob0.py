#!/usr/bin/env python3
"""ob0 (card t_17c9f9a1): reproduce 'not attached any more' for a pane in Kheira's OWN browser, with a real-browser control.

Test harness only (no product code). Drives the installed Kheira 1.3.1 on Ryzen through its Overlord (standing method, Cheng
17 Dec): OSIRIS on http://127.0.0.1:3000/, requests through the Overlord chat with ~/.hermes/scripts/trellis/driver_ryzen.py
(POST /mission/api/assist?screen=operate, never New chat).

  inner run (x2): POST /mission/api/missions/_none/open-app {node_id overlord, real_browser:false}  -> Kheira's own browser pane
  control  (x1): the same with real_browser:true                                                  -> a tab in the owner's Edge
  each run: ask 1 "read" (no pane id named, as the owner asks), ask 2 "click" (the pane id named), then close-app on the pane.
  Before and after each ask: GET /mission/api/minion-panes?node=overlord and GET /mission/api/browser/status.
  An approval card on the Overlord chat is answered 'approve' only when it names this run's pane or 127.0.0.1:3000.

Usage: run_ob0.py <out-dir> <inner|control> <label>
"""
import json
import os
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

O = "http://trellis-overlord-ryzen:4443"
HDR = {"trellis-login": "1", "Content-Type": "application/json", "Accept": "application/json"}
OSIRIS = "http://127.0.0.1:3000/"
DRIVER = os.path.expanduser("~/.hermes/scripts/trellis/driver_ryzen.py")
OUT, KIND, LABEL = sys.argv[1], sys.argv[2], sys.argv[3]
os.makedirs(OUT, exist_ok=True)
SUM = open(os.path.join(OUT, "summary.txt"), "a", buffering=1, encoding="utf-8")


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
        return e.code, {"raw": e.read().decode(errors="replace")[:600]}
    except Exception as e:  # network trouble is logged, the run goes on
        return 0, {"error": str(e)[:300]}


def snap(tag):
    """The pane list the Overlord route gives (source per pane) and the add-on tabs, written to <label>.panes.jsonl."""
    st1, panes = call("GET", "/mission/api/minion-panes?node=overlord")
    st2, bs = call("GET", "/mission/api/browser/status")
    rows = [{k: p.get(k) for k in ("pane_id", "source", "url", "opened_by", "agent_id", "mission_id", "link", "nav_error")} for p in (panes.get("panes") or [])] if st1 == 200 else panes
    tabs = [{k: t.get(k) for k in ("pane_id", "source", "url", "mission_id", "opened_by")} for t in (bs.get("tabs") or [])] if st2 == 200 else bs
    with open(os.path.join(OUT, f"{LABEL}.panes.jsonl"), "a", encoding="utf-8") as f:
        f.write(json.dumps({"t": utc(), "tag": tag, "minion_panes_http": st1, "panes": rows, "browser_status_http": st2, "connected": bs.get("connected"), "addon_tabs": tabs}) + "\n")
    say(f"{LABEL} {tag}: minion-panes HTTP {st1} {[(r.get('pane_id'), r.get('source')) for r in rows] if isinstance(rows, list) else rows} | add-on tabs {[t.get('pane_id') for t in tabs] if isinstance(tabs, list) else tabs}")


stop_approver = threading.Event()


def approver(pane):
    """Answers the Overlord chat's pending approval cards for this run's pane / OSIRIS only; logs every card it sees."""
    seen = set()
    while not stop_approver.is_set():
        st, a = call("GET", "/mission/api/assist?screen=operate", timeout=20)
        for msg in (a.get("messages") or []) if st == 200 else []:
            ap = msg.get("approval") or {}
            rid = ap.get("request_id")
            if not rid or ap.get("state") != "pending" or rid in seen:
                continue
            seen.add(rid)
            blob = json.dumps(ap)
            ours = (pane and pane in blob) or "127.0.0.1:3000" in blob
            if ours:
                st2, d2 = call("POST", "/mission/api/assist/approval", {"request_id": rid, "decision": "approve"})
                say(f"{LABEL} approved {rid} ({str(ap.get('summary'))[:90]}): HTTP {st2} {json.dumps(d2)[:120]}")
            else:
                say(f"{LABEL} approval {rid} NOT answered (not this run's pane): {blob[:200]}")
        stop_approver.wait(2)


def ask(tag, text, pane):
    snap(f"before {tag}")
    t0 = time.time()
    say(f"{LABEL} {tag} send: {text}")
    r = subprocess.run([sys.executable, "-I", DRIVER, O, OUT, f"{LABEL}-{tag}", text], capture_output=True, text=True, timeout=3700)
    say(f"{LABEL} {tag} end after {time.time() - t0:.1f}s: {r.stdout.strip()[-300:]} {r.stderr.strip()[-200:]}")
    snap(f"after {tag}")


real = KIND == "control"
where = "a tab of my own browser (Edge, attached to Kheira with the add-on)" if real else "a pane of Kheira's OWN browser (not in my Edge)"
say(f"ob0 {LABEL} start: {KIND}, real_browser {str(real).lower()}, out {OUT}")
st, v = call("GET", "/mission/api/version")
say(f"version HTTP {st}: {json.dumps(v)}")
snap("start")
st, d = call("POST", "/mission/api/missions/_none/open-app", {"node_id": "overlord", "url": OSIRIS, "real_browser": real, "allow": True}, timeout=120)
pane = d.get("pane_id")
say(f"{LABEL} open-app HTTP {st}: {json.dumps(d)[:400]}")
th = threading.Thread(target=approver, args=(pane,), daemon=True)
th.start()
time.sleep(8)
try:
    if pane:
        ask("read", f"OSIRIS (http://127.0.0.1:3000/) is ALREADY OPEN in {where}. Do not open anything new and do not navigate. "
            "Read that OSIRIS page and tell me its title and the main buttons you see on it.", pane)
        time.sleep(5)
        ask("click", f"In the OSIRIS pane {pane} ({where}, already open), click the search box once and tell me what happened. "
            "Do not open anything new, do not navigate, do not type.", pane)
    else:
        say(f"{LABEL} STOP: open-app gave no pane id")
finally:
    stop_approver.set()
    th.join(timeout=10)
    if pane:
        st, d = call("POST", "/mission/api/missions/_none/close-app", {"node_id": "overlord", "pane_id": pane}, timeout=60)
        say(f"{LABEL} close-app {pane}: HTTP {st} {json.dumps(d)[:200]}")
    snap("end")
    say(f"ob0 {LABEL} end")
