#!/usr/bin/env python3
"""K48 page-chat regression driver (from the K25/K33/K40/K47 run.py): send ONE owner line to the node's page chat through
POST /mission/api/assist, in the session the page shows (never New chat, never a new session), poll the chat and the live step
lines every second and log every new step/message to <out>/<label>.jsonl.

It presses the chat's own /stop on OUR turn only, and only after SILENT_S (540 s = 9 min) with no new step and no new message:
4 tries x 120 s egress cut + backoff is about 487 s, so a slow but living turn is never stopped. Any stop is a FAIL of the run.

Usage: driver.py <base-url> <out-dir> <label> <text>"""
import datetime
import json
import os
import ssl
import sys
import threading
import time
import urllib.error
import urllib.request

BASE, OUT_DIR, LABEL, TEXT = sys.argv[1:5]
SILENT_S = 540
CTX = ssl.create_default_context()
LOG = open(os.path.join(OUT_DIR, f"{LABEL}.jsonl"), "a", buffering=1, encoding="utf-8")


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds")


def rec(kind, **kw):
    LOG.write(json.dumps({"t": now(), "kind": kind, **kw}, ensure_ascii=False) + "\n")


def call(method, path, body=None, timeout=60):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method, headers={"Content-Type": "application/json", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
            t = r.read().decode()
            return r.status, (json.loads(t) if t.strip() else {})
    except urllib.error.HTTPError as e:
        return e.code, {"raw": e.read().decode(errors="replace")[:500]}
    except Exception as e:  # network trouble is logged, the poll goes on
        return 0, {"error": str(e)[:300]}


# wait (up to 20 min) while any turn runs in the page chat: the owner's or another; never touch it
for _ in range(120):
    st, d = call("GET", "/mission/api/assist", timeout=20)
    if st == 200 and not d.get("working"):
        break
    time.sleep(10)
rec("before", session_id=d.get("session_id"), n_messages=len(d.get("messages", []) or []), working=d.get("working"))
seen_msgs = {m.get("msg_id") for m in d.get("messages", []) or []}
pre_msgs = set(seen_msgs)
result = {}


def send():
    rec("send", text=TEXT)
    result["r"] = call("POST", "/mission/api/assist", {"text": TEXT}, timeout=3600)
    rec("post_returned", status=result["r"][0], resp=result["r"][1])


th = threading.Thread(target=send, daemon=True)
th.start()
t0 = time.time()
seen_steps = set()
last_n, last_change = -1, time.time()
mine_t0 = None
stopped = False
while th.is_alive():
    time.sleep(1)
    st, d = call("GET", "/mission/api/assist", timeout=20)
    if st != 200:
        rec("poll_err", status=st, resp=d)
        continue
    for s in d.get("steps", []) or []:
        k = (s.get("at"), s.get("kind"), s.get("text"))
        if k not in seen_steps:
            seen_steps.add(k)
            rec("step", step=s)
    for m in d.get("messages", []) or []:
        if m.get("msg_id") not in seen_msgs:
            seen_msgs.add(m.get("msg_id"))
            rec("msg", msg=m)
    owners = [m for m in d.get("messages", []) or [] if m.get("role") == "owner"]
    mine = bool(owners) and owners[-1].get("text") == TEXT and owners[-1].get("msg_id") not in pre_msgs
    if mine and mine_t0 is None:
        mine_t0 = time.time()
        rec("my_turn_started")
    if len(seen_steps) + len(seen_msgs) != last_n:
        last_n, last_change = len(seen_steps) + len(seen_msgs), time.time()
    silent = time.time() - last_change
    if not stopped and mine and silent > SILENT_S:
        stopped = True
        rec("pressing_stop", elapsed_s=round(time.time() - t0, 1), silent_s=round(silent, 1))
        st2, d2 = call("POST", "/mission/api/assist/command", {"command": "stop", "text": ""})
        rec("stop_resp", status=st2, resp=d2)
th.join(timeout=30)
st, d = call("GET", "/mission/api/assist")
for m in d.get("messages", []) or []:
    if m.get("msg_id") not in seen_msgs:
        rec("msg", msg=m)
rec("end", elapsed_s=round(time.time() - t0, 1), steps=len(seen_steps), session_id=d.get("session_id"))
print(json.dumps({"label": LABEL, "elapsed_s": round(time.time() - t0, 1), "steps": len(seen_steps), "stopped": stopped, "post_status": result.get("r", (None,))[0]}))
