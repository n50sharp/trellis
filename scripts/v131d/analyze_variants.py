#!/usr/bin/env python3
"""v131d third pass: serialization variants, Fisher exact, verbatim DSML extracts."""
import json, math

PATH = "docs/e2e-effibit01/2026-12-17/session5-events-17dec.json"
FW = "\uff5c"
msgs = json.load(open(PATH, encoding="utf-8"))["messages"]
pre = msgs[:323]

variants = {
    "compact ensure_ascii=False": sum(len(json.dumps(m, ensure_ascii=False, separators=(",", ":"))) for m in pre),
    "compact ensure_ascii=True": sum(len(json.dumps(m, ensure_ascii=True, separators=(",", ":"))) for m in pre),
    "default ensure_ascii=False": sum(len(json.dumps(m, ensure_ascii=False)) for m in pre),
    "default ensure_ascii=True": sum(len(json.dumps(m, ensure_ascii=True)) for m in pre),
    "indent=1 ensure_ascii=False": sum(len(json.dumps(m, ensure_ascii=False, indent=1)) for m in pre),
}
print("prefix chars (messages 0..322) under each serialization:")
for k, v in variants.items():
    print("  %-32s %d" % (k, v))
print("  card's verified figure             885477  (delta vs default ascii=False: %d)" % (885477 - variants["default ensure_ascii=False"]))
print("  raw file prefix bytes (approx): messages array starts after header; file total = %d" % len(open(PATH, "rb").read()))

def fisher(a, b, c, d):
    """one-sided Fisher exact: table [[a,b],[c,d]] for P(X >= a)."""
    n = a + b + c + d
    def hyp(x):
        return math.comb(a + b, x) * math.comb(c + d, a + c - x) / math.comb(n, a + c)
    lo = max(0, (a + c) - (c + d))
    hi = min(a + c, a + b)
    p = sum(hyp(x) for x in range(a, hi + 1))
    return p

# failures vs non-failures, below vs above threshold
p = fisher(7, 33, 0, 271)
print("\nFisher exact (one-sided), table [[fail_above=7, ok_above=33],[fail_below=0, ok_below=271]]: p = %.3g" % p)
print("rates: above %d/%d = %.1f%% ; below %d/%d = 0%% (rule-of-three upper 95%% bound %.2f%%)"
      % (7, 40, 100 * 7 / 40, 0, 271, 100 * 3 / 271))

def text_of(m):
    return "\n".join(b.get("text", "") for b in (m.get("content") or []) if b.get("type") == "text")

for i in (323, 335):
    t = text_of(msgs[i])
    print("\n===== message %d text, verbatim (len %d) =====" % (i, len(t)))
    print(t)
