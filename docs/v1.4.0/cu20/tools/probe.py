#!/usr/bin/env python3
# cu20 probe: one app, open-app twice, snapshots (panes, windows, processes) before / between / after. Raw files go to OUT/<app>/
import json, os, subprocess, sys, time, urllib.request, urllib.error, re
S = os.path.dirname(os.path.abspath(__file__))
BASE = "http://trellis-overlord-ryzen:4443"
app, label, out = sys.argv[1], sys.argv[2], sys.argv[3]   # app typed to open-app, label for files, out dir
os.makedirs(out, exist_ok=True)
KEEP = re.compile(r"proc=(Notepad|CalculatorApp|googleearth|EXCEL|mspaint|ApplicationFrameHost|[Pp]aint)", re.I)

def call(method, path, body=None, timeout=120):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method, headers={"Content-Type": "application/json", "trellis-login": "1"})
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read().decode() or "{}"), round(time.time() - t0, 2)
    except urllib.error.HTTPError as e:
        raw = e.read().decode(errors="replace")
        try: return e.code, json.loads(raw), round(time.time() - t0, 2)
        except ValueError: return e.code, {"raw": raw[:500]}, round(time.time() - t0, 2)

def sh(*a):
    return subprocess.run(list(a), capture_output=True, text=True, timeout=200).stdout

def snapshot(name):
    st, d, _ = call("GET", "/mission/api/minion-panes?node=overlord")
    desk = [p for p in (d.get("panes") or []) if str(p.get("pane_id", "")).startswith("desktop:")] if isinstance(d, dict) else d
    wins = sh(os.path.join(S, "winlist.sh")).splitlines()
    wl = [l for l in wins if l.startswith("total") or KEEP.search(l)]
    pr = sh(os.path.join(S, "ps.sh"), ) if False else subprocess.run([os.path.join(S, "ps.sh")], stdin=open(os.path.join(S, "procs.ps1")), capture_output=True, text=True).stdout.splitlines()
    snap = {"name": name, "panes_status": st, "desktop_panes": desk, "windows": wl, "processes": pr}
    with open(os.path.join(out, f"{label}-{name}.json"), "w") as f: json.dump(snap, f, indent=1)
    print(f"[{name}] panes={len(desk)} windows=" + " | ".join(w for w in wl[1:]) + " procs=" + str(len([p for p in pr if p.startswith('P ')])))

def opened(n):
    ts = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    st, d, secs = call("POST", "/mission/api/missions/_none/open-app", {"node_id": "overlord", "desktop_app": app})
    with open(os.path.join(out, f"{label}-open{n}.json"), "w") as f: f.write(re.sub(r"[\w.+-]+@[\w.-]+\.\w+", "<owner>", json.dumps({"at": ts, "request": {"node_id": "overlord", "desktop_app": app}, "http_status": st, "secs": secs, "answer": d}, indent=1)))
    print(f"[open{n}] {ts} HTTP {st} in {secs}s: " + re.sub(r"[\w.+-]+@[\w.-]+\.\w+", "<owner>", json.dumps(d))[:420])

snapshot("0-before")
opened(1); time.sleep(3); snapshot("1-after-open1")
opened(2); time.sleep(3); snapshot("2-after-open2")
