#!/usr/bin/env python3
"""v131d independent re-measure (card t_8319fc6e, attempt 2).

Read-only over docs/e2e-effibit01/2026-12-17/session5-events-17dec.json.
Recomputes, from the raw bytes, the numbers the findings doc quotes:
history size at first failure / last clean toolCall, the below/above split,
and the secondary patterns (turn position, elapsed time, preceding tool).

History scale = len(json.dumps(msg)) with json.dumps defaults
(ensure_ascii=True, ", "/": " separators) - the scale on which the card's
885,477 chars at index 323 was measured. The compact/UTF-8 scale is reported
alongside for completeness.

Writes scripts/v131d/verify_numbers.json and prints a human table.
"""
import json, collections, math
from datetime import datetime, timezone

PATH = "docs/e2e-effibit01/2026-12-17/session5-events-17dec.json"
FW = "\uff5c"
DSML_MARKERS = (FW + "DSML" + FW, FW + "tool_calls" + FW, FW + "tool_call" + FW,
                "<|tool_calls_begin|>", "<|tool_call|>", "\U0001f680")

def has_dsml(s: str) -> bool:
    return any(m in s for m in DSML_MARKERS)

def blocks(m, t):
    return [b for b in (m.get("content") or []) if b.get("type") == t]

def parse(ts):
    return datetime.fromisoformat(ts.replace("Z", "+00:00"))

def fisher_two_sided(a, b, c, d):
    """Exact two-sided Fisher test on [[a,b],[c,d]]; returns p."""
    n = a + b + c + d
    r1, r2, c1 = a + b, c + d, a + c
    def hyp(x):
        return math.comb(r1, x) * math.comb(r2, c1 - x) / math.comb(n, c1)
    p0 = hyp(a)
    return min(1.0, sum(hyp(x) for x in range(max(0, c1 - r2), min(r1, c1) + 1)
                        if hyp(x) <= p0 * (1 + 1e-9)))

def main():
    doc = json.load(open(PATH, encoding="utf-8"))
    msgs = doc["messages"]
    n = len(msgs)

    # history size before message i on two scales
    cum = [0] * (n + 1)       # card scale: json.dumps defaults (ensure_ascii=True)
    cumu = [0] * (n + 1)      # UTF-8 compact scale
    for i, m in enumerate(msgs):
        cum[i + 1] = cum[i] + len(json.dumps(m))
        cumu[i + 1] = cumu[i] + len(json.dumps(m, ensure_ascii=False, separators=(",", ":")))

    kinds = collections.Counter(m.get("kind") for m in msgs)
    rows = []
    turn = -1
    turn_replies = collections.Counter()
    # first pass: assign turns and count replies per turn
    turns = []
    for i, m in enumerate(msgs):
        if m.get("kind") == "user_msg":
            turns.append(i)
    def turn_of(i):
        t = -1
        for u in turns:
            if u < i:
                t = u
            else:
                break
        return t

    for i, m in enumerate(msgs):
        if m.get("kind") != "assistant_msg":
            continue
        t = turn_of(i)
        turn_replies[t] += 1
        rows.append({"index": i, "ts": m.get("ts"), "turn": t,
                     "turn_reply_no": turn_replies[t],
                     "hist_chars": cum[i], "hist_chars_utf8": cumu[i],
                     "hist_msgs": i,
                     "hist_owner": sum(1 for x in msgs[:i] if x.get("kind") == "user_msg"),
                     "hist_assistant": sum(1 for x in msgs[:i] if x.get("kind") == "assistant_msg")})

    # second pass: classify text, attach tool names + preceding tool
    for r in rows:
        i = r["index"]
        m = msgs[i]
        text = "\n".join(b.get("text", "") for b in blocks(m, "text"))
        calls = blocks(m, "toolCall")
        r["text_chars"] = len(text)
        r["tool_calls"] = [c.get("name") for c in calls]
        r["n_calls"] = len(calls)
        r["dsml"] = has_dsml(text)
        r["ascii_pipe"] = "|" in text
        r["prev_tool"] = None
        for j in range(i - 1, -1, -1):
            pc = blocks(msgs[j], "toolCall")
            if pc:
                r["prev_tool"] = pc[-1].get("name")
                break
        r["last_owner"] = text.startswith("") and None
        r["cls"] = ("dsml+call" if r["dsml"] and r["n_calls"] else
                    "dsml-only" if r["dsml"] else
                    "call" if r["n_calls"] else "text")

    fails = [r for r in rows if r["cls"] == "dsml-only"]
    mixed = [r for r in rows if r["cls"] == "dsml+call"]
    calls = [r for r in rows if r["cls"] == "call"]
    first = fails[0]
    last_ok_before = [r for r in calls if r["index"] < first["index"]][-1]
    last_ok_overall = calls[-1]
    TH = first["hist_chars"]

    below = [r for r in rows if r["hist_chars"] < TH]
    above = [r for r in rows if r["hist_chars"] >= TH]
    def tally(rs):
        return dict(collections.Counter(r["cls"] for r in rs))
    below_fail = sum(1 for r in below if r["cls"] == "dsml-only")
    above_fail = sum(1 for r in above if r["cls"] == "dsml-only")
    p = fisher_two_sided(below_fail, len(below) - below_fail,
                         above_fail, len(above) - above_fail)

    def bucket(ch):
        edges = [0, 100_000, 250_000, 500_000, 700_000, 800_000, 900_000,
                 950_000, 1_000_000, 10**9]
        for lo, hi in zip(edges, edges[1:]):
            if lo <= ch < hi:
                return f"{lo//1000}-{hi//1000}k"
        return "?"

    buckets = collections.OrderedDict()
    for r in rows:
        e = buckets.setdefault(bucket(r["hist_chars"]), collections.Counter())
        e["replies"] += 1
        e[r["cls"]] += 1

    # secondary patterns
    t0 = parse(rows[0]["ts"])
    fails_detail = []
    for r in fails:
        m = msgs[r["index"]]
        text = "\n".join(b.get("text", "") for b in blocks(m, "text"))
        fails_detail.append({
            "index": r["index"], "ts": r["ts"],
            "hist_chars": r["hist_chars"], "hist_msgs": r["hist_msgs"],
            "turn": r["turn"], "turn_reply_no": r["turn_reply_no"],
            "prev_tool": r["prev_tool"],
            "elapsed_s": round((parse(r["ts"]) - t0).total_seconds(), 1),
            "has_opening_envelope": (FW + "DSML" + FW + "tool_calls") in text,
            "has_invoke_name": 'invoke name="' in text,
            "text_chars": r["text_chars"],
        })

    owner_turn_sizes = {r["turn"]: (r["turn_reply_no"]) for r in rows if r["turn"] >= 0}
    multi = {t for t, c in turn_replies.items() if c >= 2}
    fails_multi = len([r for r in fails if r["turn"] in multi])

    # gaps between consecutive assistant replies, failure vs clean
    gaps = []
    for a, b in zip(rows, rows[1:]):
        gaps.append((b["index"], b["cls"],
                     round((parse(b["ts"]) - parse(a["ts"])).total_seconds(), 1)))
    fail_gaps = [g for i, c, g in gaps if c == "dsml-only"]
    clean_gaps = [g for i, c, g in gaps if c == "call"]

    # regression window 09:09-09:24Z
    w0 = datetime(2026, 12, 17, 9, 9, tzinfo=timezone.utc)
    w1 = datetime(2026, 12, 17, 9, 24, tzinfo=timezone.utc)
    win = [r for r in rows if w0 <= parse(r["ts"]) <= w1]

    out = {
        "n_messages": n, "kinds": dict(kinds),
        "n_assistant": len(rows), "n_failures": len(fails),
        "failure_indices": [r["index"] for r in fails],
        "mixed_indices": [r["index"] for r in mixed],
        "first_failure": fails_detail[0],
        "last_success_before_first_failure": {
            "index": last_ok_before["index"], "ts": last_ok_before["ts"],
            "hist_chars": last_ok_before["hist_chars"],
            "hist_chars_utf8": last_ok_before["hist_chars_utf8"],
            "hist_msgs": last_ok_before["hist_msgs"],
            "tool": last_ok_before["tool_calls"]},
        "last_success_overall": {
            "index": last_ok_overall["index"], "ts": last_ok_overall["ts"],
            "hist_chars": last_ok_overall["hist_chars"],
            "hist_chars_utf8": last_ok_overall["hist_chars_utf8"],
            "hist_msgs": last_ok_overall["hist_msgs"],
            "tool": last_ok_overall["tool_calls"]},
        "threshold_chars": TH,
        "below": {"replies": len(below), **tally(below)},
        "at_or_above": {"replies": len(above), **tally(above)},
        "fisher_p": p,
        "buckets": {k: dict(v) for k, v in buckets.items()},
        "clean_calls_above_first_failure_hist": len(
            [r for r in calls if r["hist_chars"] > TH]),
        "clean_calls_above_median_failure_hist": len(
            [r for r in calls if r["hist_chars"] > sorted(x["hist_chars"] for x in fails)[len(fails)//2]]),
        "median_failure_hist": sorted(x["hist_chars"] for x in fails)[len(fails)//2],
        "fails_detail": fails_detail,
        "fails_in_multi_reply_turns": fails_multi,
        "multi_reply_turns": len(multi),
        "total_turns": len(turn_replies),
        "fail_turn_positions": collections.Counter(r["turn_reply_no"] for r in fails),
        "prev_tool_on_fail": collections.Counter(str(r["prev_tool"]) for r in fails),
        "gap_s_before_fail": fail_gaps,
        "gap_s_before_clean_call_median": sorted(clean_gaps)[len(clean_gaps)//2] if clean_gaps else None,
        "window_0909_0924": {"replies": len(win),
                             "chars_start": win[0]["hist_chars"] if win else None,
                             "chars_end": win[-1]["hist_chars"] if win else None,
                             "dsml": sum(1 for r in win if r["dsml"])},
        "text_chars_all_fail": [r["text_chars"] for r in fails],
    }
    json.dump(out, open("scripts/v131d/verify_numbers.json", "w"), indent=1)
    print(json.dumps({k: out[k] for k in (
        "n_messages", "kinds", "n_assistant", "n_failures", "failure_indices",
        "mixed_indices", "first_failure", "last_success_before_first_failure",
        "last_success_overall", "threshold_chars", "below", "at_or_above",
        "fisher_p", "buckets", "clean_calls_above_first_failure_hist",
        "clean_calls_above_median_failure_hist", "median_failure_hist",
        "fails_in_multi_reply_turns", "multi_reply_turns", "total_turns",
        "fail_turn_positions", "prev_tool_on_fail", "gap_s_before_fail",
        "gap_s_before_clean_call_median", "window_0909_0924",
        "text_chars_all_fail")}, indent=1, default=str))

if __name__ == "__main__":
    main()
