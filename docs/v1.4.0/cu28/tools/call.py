#!/usr/bin/env python3
"""cu28: one open-app request against Kheira on Ryzen. call.py <label> <desktop_app text> -> raw/<label>.json (time, request, HTTP status, seconds, answer).
Owner e-mail and Windows user name are replaced by <owner> / <user>."""
import json, os, re, sys, time, urllib.request, urllib.error
BASE = "http://trellis-overlord-ryzen:4443"
S = os.path.dirname(os.path.abspath(__file__)); OUT = os.path.join(S, "..", "raw")
def clean(t): return re.sub(r"\bwinuser\b", "<user>", re.sub(r"[\w.+-]+@[\w.-]+\.\w+", "<owner>", t))
def call(method, path, body=None, timeout=120):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method, headers={"Content-Type": "application/json", "trellis-login": "1"})
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r: return r.status, json.loads(r.read().decode() or "{}"), round(time.time() - t0, 2)
    except urllib.error.HTTPError as e:
        raw = e.read().decode(errors="replace")
        try: return e.code, json.loads(raw), round(time.time() - t0, 2)
        except ValueError: return e.code, {"raw": raw[:500]}, round(time.time() - t0, 2)
if __name__ == "__main__":
    label, app = sys.argv[1], sys.argv[2]
    ts = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    req = {"node_id": "overlord", "desktop_app": app}
    st, d, secs = call("POST", "/mission/api/missions/_none/open-app", req)
    rec = {"at": ts, "request": req, "http_status": st, "secs": secs, "answer": d}
    open(os.path.join(OUT, label + ".json"), "w").write(clean(json.dumps(rec, indent=1)))
    print(f"[{label}] {ts} HTTP {st} in {secs}s  request={app!r}\n   " + clean(json.dumps(d))[:600])
