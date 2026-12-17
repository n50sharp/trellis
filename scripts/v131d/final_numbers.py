#!/usr/bin/env python3
"""v131d final numbers block, all on the card's own scale (json.dumps default, ensure_ascii=True)."""
import json, statistics, math

PATH = "docs/e2e-effibit01/2026-12-17/session5-events-17dec.json"
FW = "\uff5c"
msgs = json.load(open(PATH, encoding="utf-8"))["messages"]
def text_of(m): return "\n".join(b.get("text", "") for b in (m.get("content") or []) if b.get("type") == "text")
def calls(m): return [b for b in (m.get("content") or []) if b.get("type") == "toolCall"]

cum = [0] * (len(msgs) + 1)
for i, m in enumerate(msgs):
    cum[i + 1] = cum[i] + len(json.dumps(m))   # default separators, ensure_ascii=True

rows = [(i, m) for i, m in enumerate(msgs) if m["kind"] == "assistant_msg"]
def cls(m):
    t = text_of(m)
    d = FW + "DSML" + FW in t
    return ("dsml-only" if d and not calls(m) else
            "dsml+call" if d else
            "call" if calls(m) else "text")

print("SCALE: len(json.dumps(msg)) default separators, ensure_ascii=True (the card's 885,477 = this scale at index 323)\n")
print("| index | ts | hist chars | msgs before | class | tools |")
for i, m in rows:
    if i in (322, 323, 335, 340, 355, 361, 364, 369, 372, 373):
        print("| %d | %s | %d | %d | %s | %s |" % (i, m["ts"][11:19], cum[i], i, cls(m),
              ",".join(b.get("name") for b in calls(m)) or "-"))

print("\nfirst failure (323): hist=%d chars, %d prior msgs, prior owner=%d prior assistant=%d, est tokens=%.0f"
      % (cum[323], 323, sum(1 for x in msgs[:323] if x["kind"] == "user_msg"),
         sum(1 for x in msgs[:323] if x["kind"] == "assistant_msg"), cum[323] / 4))
print("last success before it (322): hist=%d chars, %d prior msgs" % (cum[322], 322))
print("last success overall (372): hist=%d chars, %d prior msgs, tools=%s"
      % (cum[372], 372, ",".join(b.get("name") for b in calls(msgs[372]))))
print("delta first-failure minus last-success-before = %d chars" % (cum[323] - cum[322]))
print("max history on a clean tool-call reply = %d (index 372); first-failure hist is %d (%.1f%% of it)"
      % (cum[372], cum[323], 100 * cum[323] / cum[372]))

TH = cum[323]
below = [(i, m) for i, m in rows if cum[i] < TH]
above = [(i, m) for i, m in rows if cum[i] >= TH]
def tally(rs):
    from collections import Counter
    return dict(Counter(cls(m) for _, m in rs))
print("\nbelow threshold: %d replies %s" % (len(below), tally(below)))
print("at/above threshold: %d replies %s" % (len(above), tally(above)))

f = [cum[i] for i, m in above if cls(m) == "dsml-only"]
s = [cum[i] for i, m in above if cls(m) == "call"]
print("failure hist: %d..%d (median %d)" % (min(f), max(f), statistics.median(f)))
print("clean-call hist (>=TH): %d..%d (median %d)" % (min(s), max(s), statistics.median(s)))
print("clean calls with MORE history than the FIRST failure (%d): %d of %d" % (TH, sum(1 for x in s if x > TH), len(s)))
print("clean calls with more history than the MEDIAN failure (%d): %d of %d" % (statistics.median(f), sum(1 for x in s if x > statistics.median(f)), len(s)))

# turn-level
turns = []
cur = None
for i, m in enumerate(msgs):
    if m["kind"] == "user_msg":
        cur = {"owner": i, "fail": 0, "replies": 0}
        turns.append(cur)
    elif m["kind"] == "assistant_msg" and cur is not None:
        cur["replies"] += 1
        cur["fail"] += cls(m) == "dsml-only"
print("\nowner turns=%d; turns with a dsml-only reply=%d; multi-reply turns=%d; multi-reply turns with dsml-only=%d"
      % (len(turns), sum(1 for t in turns if t["fail"]),
         sum(1 for t in turns if t["replies"] >= 2), sum(1 for t in turns if t["replies"] >= 2 and t["fail"])))

# exact 323 text for the doc excerpt
t = text_of(msgs[323])
open("scripts/v131d/dsml_323.txt", "w", encoding="utf-8").write(t)
print("\n323 text chars=%d ff5c=%d ascii_pipe=%d opening_envelope=%s"
      % (len(t), t.count(FW), t.count("|"), ("<" + FW + "DSML" + FW) in t.split("\n\n")[-1][:40]))
print("323 excerpt first DSML line:", repr(t.split("\n\n")[-1].split("\n")[0][:160]))
