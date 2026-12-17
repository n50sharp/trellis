#!/usr/bin/env python3
"""v131d second pass: threshold traffic, interleaving, markup shape, timing, tokens."""
import json, collections, statistics
from datetime import datetime

PATH = "docs/e2e-effibit01/2026-12-17/session5-events-17dec.json"
FW = "\uff5c"
doc = json.load(open(PATH, encoding="utf-8"))
msgs = doc["messages"]

def blocks(m, t):
    return [b for b in (m.get("content") or []) if b.get("type") == t]

def text_of(m):
    return "\n".join(b.get("text", "") for b in blocks(m, "text"))

def has_dsml(s):
    return FW + "DSML" + FW in s or "<|tool_calls_begin|>" in s or "<|tool_call|>" in s

# two size measures: compact and default json.dumps (the card's 885,477)
cum_c = [0] * (len(msgs) + 1)
cum_d = [0] * (len(msgs) + 1)
for i, m in enumerate(msgs):
    cum_c[i + 1] = cum_c[i] + len(json.dumps(m, ensure_ascii=False, separators=(",", ":")))
    cum_d[i + 1] = cum_d[i] + len(json.dumps(m, ensure_ascii=False))
print("chars before index 323: compact=%d default=%d" % (cum_c[323], cum_d[323]))
print("chars before index 372: compact=%d default=%d" % (cum_c[372], cum_d[372]))

rows = []
for i, m in enumerate(msgs):
    if m.get("kind") != "assistant_msg":
        continue
    t = text_of(m)
    calls = blocks(m, "toolCall")
    rows.append(dict(i=i, ts=m["ts"], hc=cum_c[i], hd=cum_d[i],
                     calls=[c.get("name") for c in calls], n=len(calls),
                     dsml=has_dsml(t), txt=len(t),
                     think=len("\n".join(b.get("thinking", "") for b in blocks(m, "thinking")))))

first = next(r for r in rows if r["dsml"] and r["n"] == 0)
TH = first["hc"]
print("\nthreshold compact chars = %d (default %d), msgs = %d" % (TH, first["hd"], first["i"]))

below = [r for r in rows if r["hc"] < TH]
above = [r for r in rows if r["hc"] >= TH]
def tally(rs):
    return dict(replies=len(rs),
                fail=sum(1 for r in rs if r["dsml"] and r["n"] == 0),
                dsml_call=sum(1 for r in rs if r["dsml"] and r["n"] > 0),
                clean_call=sum(1 for r in rs if not r["dsml"] and r["n"] > 0),
                text_only_no_tool=sum(1 for r in rs if not r["dsml"] and r["n"] == 0))
print("BELOW threshold:", tally(below))
print("AT/ABOVE threshold:", tally(above))

# exact overlap of history sizes: failures vs clean-toolcall replies at/above threshold
f = [r["hc"] for r in above if r["dsml"] and r["n"] == 0]
s = [r["hc"] for r in above if not r["dsml"] and r["n"] > 0]
print("failure hist range: %d..%d median %d" % (min(f), max(f), statistics.median(f)))
print("clean-call hist range: %d..%d median %d" % (min(s), max(s), statistics.median(s)))
print("clean calls ABOVE max failure hist (%d): %d of %d" % (max(f), sum(1 for x in s if x > max(f)), len(s)))

# tense: every failure preceded by what?
print("\nTURN SHAPE from index 315 to end")
for i in range(315, len(msgs)):
    m = msgs[i]
    k = m.get("kind")
    t = text_of(m)
    ncalls = len(blocks(m, "toolCall"))
    tag = "DSML" if has_dsml(t) else ("call:" + ",".join(c.get("name") for c in blocks(m, "toolCall")) if ncalls else "text")
    print(i, m["ts"][11:19], k, tag, "len=%d" % len(t))

# markup shape for every DSML reply
print("\nMARKUP SHAPE")
for r in rows:
    if not r["dsml"]:
        continue
    m = msgs[r["i"]]
    t = text_of(m)
    print(r["i"], "call=%s" % (r["calls"] or "-"),
          "opening_tool_calls=%s" % (("<" + FW + "DSML" + FW + "tool_calls") in t),
          "invoke_name=%s" % ('invoke name="' in t),
          "closing_invoke=%s" % (("</" + FW + "DSML" + FW + "invoke") in t),
          "closing_tool_calls=%s" % (("</" + FW + "DSML" + FW + "tool_calls") in t),
          "parameter=%s" % ('parameter name=' in t),
          "ff5c_count=%d" % t.count(FW),
          "ascii_pipe=%d" % t.count("|"))

# earlier leakage: any U+FF5C anywhere before 323
print("\nU+FF5C before 323:",
      [(i, msgs[i]["kind"], text_of(msgs[i]).count(FW)) for i in range(323)
       if text_of(msgs[i]).count(FW)])
print("U+FF5C in thinking blocks anywhere:",
      [(i) for i, m in enumerate(msgs) for b in blocks(m, "thinking") if FW in b.get("thinking", "")])

# timing: gap from previous event and from previous assistant reply
def parse(x): return datetime.fromisoformat(x.replace("Z", "+00:00"))
print("\nTIMING")
prev = None
for r in rows:
    if r["i"] < 315: continue
    gap = (parse(r["ts"]) - prev).total_seconds() if prev else None
    print(r["i"], "gap_s=%.1f" % gap if gap is not None else "gap_s=-",
          "think=%d txt=%d" % (r["think"], r["txt"]),
          "DSML" if r["dsml"] else ("call" if r["n"] else "text"))
    prev = parse(r["ts"])

# failure rate per owner turn after first failure
turns = []
cur = None
for i in range(323, len(msgs)):
    m = msgs[i]
    if m["kind"] == "user_msg":
        cur = {"owner": i, "replies": []}
        turns.append(cur)
    elif m["kind"] == "assistant_msg" and cur is not None:
        cur["replies"].append(i)
print("\nOWNER TURNS AFTER 323: %d" % len(turns))
fail_idx = {r["i"] for r in rows if r["dsml"] and r["n"] == 0}
for t in turns:
    print("owner@%d replies=%s failed=%s" % (t["owner"], t["replies"],
          [x for x in t["replies"] if x in fail_idx]))
