#!/usr/bin/env python3
import json, glob, os, sys
S = os.path.dirname(os.path.abspath(__file__))
for f in sorted(glob.glob(os.path.join(S, "..", "raw", "*.json"))):
    d = json.load(open(f)); a = d["answer"]; e = a.get("error") if isinstance(a, dict) else None
    if e: res = f'{e.get("code")}: {e.get("message")}'
    else: res = "OK " + json.dumps({k: a.get(k) for k in ("title", "app", "reused") if k in a} | ({"window": a.get("window")} if "window" in a else {}))
    print(f'{os.path.basename(f)[:-5]} | {d["at"][11:19]} | {d["request"]["desktop_app"]!r} | HTTP {d["http_status"]} {d["secs"]}s | {res}')
