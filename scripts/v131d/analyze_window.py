#!/usr/bin/env python3
"""v131d fourth pass: regression window (09:09-09:24Z) history sizes and turn summary."""
import json
from datetime import datetime

PATH = "docs/e2e-effibit01/2026-12-17/session5-events-17dec.json"
FW = "\uff5c"
msgs = json.load(open(PATH, encoding="utf-8"))["messages"]
def parse(t): return datetime.fromisoformat(t.replace("Z", "+00:00"))

cum = [0] * (len(msgs) + 1)
for i, m in enumerate(msgs):
    cum[i + 1] = cum[i] + len(json.dumps(m, ensure_ascii=True))

lo = parse("2026-12-17T09:09:00Z"); hi = parse("2026-12-17T09:24:30Z")
win = [(i, m) for i, m in enumerate(msgs) if lo <= parse(m["ts"]) <= hi]
print("regression window 09:09-09:24Z: %d events, indices %d..%d" % (len(win), win[0][0], win[-1][0]))
print("  history chars at window start: %d ; at window end: %d" % (cum[win[0][0]], cum[win[-1][0] + 1]))
print("  assistant replies in window: %d" % sum(1 for _, m in win if m["kind"] == "assistant_msg"))
print("  owner messages in window: %d" % sum(1 for _, m in win if m["kind"] == "user_msg"))

# whole-session assistant reply text sizes vs DSML
def text_of(m): return "\n".join(b.get("text", "") for b in (m.get("content") or []) if b.get("type") == "text")
rows = [(i, m) for i, m in enumerate(msgs) if m["kind"] == "assistant_msg"]
fail = [(i, m) for i, m in rows if FW + "DSML" + FW in text_of(m) and not any(b.get("type") == "toolCall" for b in m["content"])]
print("\nfailures: %d of %d assistant replies = %.1f%%" % (len(fail), len(rows), 100*len(fail)/len(rows)))
print("first failure %s, last event %s, elapsed %s" % (fail[0][1]["ts"], msgs[-1]["ts"],
      parse(msgs[-1]["ts"]) - parse(fail[0][1]["ts"])))
print("session start %s -> first failure %s = %s" % (msgs[0]["ts"], fail[0][1]["ts"],
      parse(fail[0][1]["ts"]) - parse(msgs[0]["ts"])))

# owner turns: total, and turns containing >=1 failure
turns = []
cur = None
for i, m in enumerate(msgs):
    if m["kind"] == "user_msg":
        cur = {"owner": i, "replies": [], "fail": 0}
        turns.append(cur)
    elif m["kind"] == "assistant_msg" and cur is not None:
        cur["replies"].append(i)
fset = {i for i, _ in fail}
for t in turns:
    t["fail"] = sum(1 for x in t["replies"] if x in fset)
print("\nowner turns: %d ; turns with >=1 failure: %d" % (len(turns), sum(1 for t in turns if t["fail"])))
print("turns with failure:", [(t["owner"], t["fail"]) for t in turns if t["fail"]])
print("multi-reply turns (>=2 replies) with failure / total multi-reply turns: %d/%d" %
      (sum(1 for t in turns if t["fail"] and len(t["replies"]) >= 2),
       sum(1 for t in turns if len(t["replies"]) >= 2)))

# working-set growth inside the 11 failing turns: chars added per turn
print("\nchars added by owner turn (owner msg + replies), last 12 turns:")
for t in turns[-12:]:
    end = t["replies"][-1] + 1 if t["replies"] else t["owner"] + 1
    print("  owner@%-3d events=%-2d +chars=%d fail=%d" % (t["owner"], end - t["owner"], cum[end] - cum[t["owner"]], t["fail"]))
