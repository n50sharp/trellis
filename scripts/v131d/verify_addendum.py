#!/usr/bin/env python3
"""v131d addendum: turn-position base rates, thinking-channel DSML, first-of-turn."""
import json, collections

PATH = "docs/e2e-effibit01/2026-12-17/session5-events-17dec.json"
FW = "\uff5c"
TH = 885_477

def has(s):
    return (FW + "DSML" + FW) in s

doc = json.load(open(PATH, encoding="utf-8"))
msgs = doc["messages"]
turns = [i for i, m in enumerate(msgs) if m.get("kind") == "user_msg"]

def turn_of(i):
    t = -1
    for u in turns:
        if u < i:
            t = u
        else:
            break
    return t

cum = [0] * (len(msgs) + 1)
for i, m in enumerate(msgs):
    cum[i + 1] = cum[i] + len(json.dumps(m))

rec = []
cnt = collections.Counter()
for i, m in enumerate(msgs):
    if m.get("kind") != "assistant_msg":
        continue
    t = turn_of(i)
    cnt[t] += 1
    blocks = m.get("content") or []
    txt = "\n".join(b.get("text", "") for b in blocks if b.get("type") == "text")
    ncalls = len([b for b in blocks if b.get("type") == "toolCall"])
    rec.append((i, t, cnt[t], ncalls, has(txt), cum[i]))

below = [r for r in rec if r[5] < TH]
above = [r for r in rec if r[5] >= TH]

def n(rs, pred):
    return sum(1 for r in rs if pred(r))

print("below total", len(below), "non-first", n(below, lambda r: r[2] >= 2),
      "fail", n(below, lambda r: r[2] >= 2 and r[4] and r[3] == 0))
print("above total", len(above), "non-first", n(above, lambda r: r[2] >= 2),
      "fail", n(above, lambda r: r[2] >= 2 and r[4] and r[3] == 0))
print("above first-of-turn", n(above, lambda r: r[2] == 1),
      "fail", n(above, lambda r: r[2] == 1 and r[4] and r[3] == 0),
      "clean calls", n(above, lambda r: r[2] == 1 and r[3] > 0))
print("turns above TH", len({r[1] for r in above}),
      "turns with dsml-only above TH", len({r[1] for r in above if r[4] and r[3] == 0}))
print("max hist first-of-turn reply", max(r[5] for r in rec if r[2] == 1))
print("max hist clean call", max(r[5] for r in rec if r[3] > 0 and not r[4]))
print("dsml-only per turn >1:",
      collections.Counter(r[1] for r in above if r[4] and r[3] == 0))

think = [i for i, m in enumerate(msgs) if any(
    b.get("type") == "thinking" and has(b.get("thinking", "")) for b in (m.get("content") or []))]
print("dsml inside thinking blocks:", think)

# replies after the first failure and their classes
after = [r for r in rec if r[0] > 323]
print("replies after first failure:", len(after),
      collections.Counter("dsml-only" if r[4] and r[3] == 0 else
                          "dsml+call" if r[4] else
                          "call" if r[3] else "text" for r in after))
