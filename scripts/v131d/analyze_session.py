#!/usr/bin/env python3
"""v131d diagnosis: numeric correlation between history size and DSML-as-text replies.

Read-only over docs/e2e-effibit01/2026-12-17/session5-events-17dec.json.
Emits a JSON summary to scripts/v131d/analysis.json plus a human table on stdout.

Definitions used (matching the card's verified facts):
  DSML markup      = text containing U+FF5C FULLWIDTH VERTICAL LINE adjacent to DSML
                     tokens (or the ASCII-pipe cousins <|tool_calls_begin|>).
  history(i)       = the JSON of messages[0:i] as the runtime sends it (chars).
  success          = assistant_msg with a real toolCall block.
  failure          = assistant_msg carrying DSML text and NO toolCall block.
"""
import json, collections, sys

PATH = "docs/e2e-effibit01/2026-12-17/session5-events-17dec.json"
FW = "\uff5c"  # FULLWIDTH VERTICAL LINE
DSML_MARKERS = [
    FW + "DSML" + FW,
    "<" + FW + "tool_calls_begin" + FW + ">",
    "<" + FW + "tool_call" + FW + ">",
    "<|tool_calls_begin|>",
    "<|tool_call|>",
    FW + "DSML" + FW + "tool_calls",
]

def has_dsml(text: str) -> bool:
    return any(m in text for m in DSML_MARKERS)

def blocks(m, t):
    return [b for b in (m.get("content") or []) if b.get("type") == t]

def main():
    doc = json.load(open(PATH, encoding="utf-8"))
    msgs = doc["messages"]

    # cumulative JSON chars per prefix (history size before message i)
    cum = [0] * (len(msgs) + 1)
    for i, m in enumerate(msgs):
        cum[i + 1] = cum[i] + len(json.dumps(m, ensure_ascii=False, separators=(",", ":")))

    rows = []
    for i, m in enumerate(msgs):
        if m.get("kind") != "assistant_msg":
            continue
        text = "\n".join(b.get("text", "") for b in blocks(m, "text"))
        thinking = "\n".join(b.get("thinking", "") for b in blocks(m, "thinking"))
        calls = blocks(m, "toolCall")
        dsml_text = has_dsml(text)
        dsml_think = has_dsml(thinking)
        rows.append({
            "index": i,
            "ts": m.get("ts"),
            "hist_chars": cum[i],
            "hist_msgs": i,
            "hist_owner": sum(1 for x in msgs[:i] if x.get("kind") == "user_msg"),
            "hist_assistant": sum(1 for x in msgs[:i] if x.get("kind") == "assistant_msg"),
            "prior_dsml_replies": sum(1 for r in rows if r["dsml_text"]),
            "tool_calls": [c.get("name") for c in calls],
            "n_tool_calls": len(calls),
            "text_chars": len(text),
            "dsml_text": dsml_text,
            "dsml_thinking": dsml_think,
        })

    failures = [r for r in rows if r["dsml_text"] and r["n_tool_calls"] == 0]
    with_call = [r for r in rows if r["dsml_text"] and r["n_tool_calls"] > 0]
    dsml_any = [r for r in rows if r["dsml_text"] or r["dsml_thinking"]]
    successes = [r for r in rows if r["n_tool_calls"] > 0 and not r["dsml_text"]]

    first_fail = failures[0] if failures else None
    last_success_before = None
    for r in reversed(rows):
        if r["index"] < first_fail["index"] and r["n_tool_calls"] > 0 and not r["dsml_text"]:
            last_success_before = r
            break
    last_success_overall = successes[-1] if successes else None
    successes_after_first_fail = [r for r in successes if r["index"] > first_fail["index"]]

    # per-assistant-reply failure rate in buckets of history size
    def bucket(ch):
        for lo, hi in [(0, 100_000), (100_000, 250_000), (250_000, 500_000),
                       (500_000, 700_000), (700_000, 800_000), (800_000, 900_000),
                       (900_000, 1_000_000), (1_000_000, 10**9)]:
            if lo <= ch < hi:
                return f"{lo//1000}k-{hi//1000}k" if hi < 10**9 else f">={lo//1000}k"
        return "?"

    buckets = collections.OrderedDict()
    for r in rows:
        b = bucket(r["hist_chars"])
        e = buckets.setdefault(b, {"replies": 0, "fail": 0, "with_call_dsml": 0, "clean": 0})
        e["replies"] += 1
        if r["dsml_text"] and r["n_tool_calls"] == 0:
            e["fail"] += 1
        elif r["dsml_text"]:
            e["with_call_dsml"] += 1
        else:
            e["clean"] += 1

    # tool names carried inside DSML text vs real calls after first failure
    def dsml_tool(text):
        for name in ["pane_act", "pane_open", "pane_snapshot", "type", "click",
                     "navigate", "search", "key", "select", "batch", "read"]:
            if 'name="' + name + '"' in text or 'invoke name="' + name + '"' in text:
                return name
        return "?"

    fail_detail = []
    for r in failures:
        m = msgs[r["index"]]
        text = "\n".join(b.get("text", "") for b in blocks(m, "text"))
        fail_detail.append({
            **{k: r[k] for k in ("index", "ts", "hist_chars", "hist_msgs", "text_chars",
                                 "prior_dsml_replies")},
            "dsml_tool": dsml_tool(text),
            "has_opening_tags": ("<" + FW + "DSML" + FW + "tool_calls") in text,
            "has_closing_tags": ("</" + FW + "DSML" + FW + "tool_calls") in text,
            "head": text[:120],
        })

    # timing: gaps between consecutive assistant replies and DSML clustering
    times = []
    for r in rows:
        times.append(r["ts"])
    from datetime import datetime
    def parse(t):
        return datetime.fromisoformat(t.replace("Z", "+00:00"))

    out = {
        "n_messages": len(msgs),
        "kinds": dict(collections.Counter(m.get("kind") for m in msgs)),
        "n_assistant": len(rows),
        "n_failures": len(failures),
        "failure_indices": [r["index"] for r in failures],
        "with_call_dsml_indices": [r["index"] for r in with_call],
        "dsml_in_thinking_indices": [r["index"] for r in rows if r["dsml_thinking"]],
        "first_failure": first_fail,
        "last_success_before_first_failure": last_success_before,
        "last_success_overall": last_success_overall,
        "successes_after_first_failure_count": len(successes_after_first_fail),
        "successes_after_first_failure": [
            {k: r[k] for k in ("index", "ts", "hist_chars", "hist_msgs", "tool_calls", "text_chars")}
            for r in successes_after_first_fail
        ],
        "max_hist_chars_clean_reply": max((r["hist_chars"] for r in successes), default=None),
        "buckets": buckets,
        "fail_detail": fail_detail,
        "first_ts": rows[0]["ts"],
        "last_ts": rows[-1]["ts"],
    }
    json.dump(out, open("scripts/v131d/analysis.json", "w"), indent=1)
    print(json.dumps({k: out[k] for k in ("n_messages", "n_assistant", "n_failures",
                                          "failure_indices", "with_call_dsml_indices",
                                          "dsml_in_thinking_indices",
                                          "first_failure",
                                          "last_success_before_first_failure",
                                          "last_success_overall",
                                          "successes_after_first_failure_count",
                                          "max_hist_chars_clean_reply")}, indent=1))
    print("\nBUCKETS")
    for b, e in buckets.items():
        print(b, e)
    print("\nFAIL DETAIL")
    for f in fail_detail:
        print(f["index"], f["ts"], f["hist_chars"], f["hist_msgs"], f["dsml_tool"],
              "opening=%s closing=%s" % (f["has_opening_tags"], f["has_closing_tags"]),
              f["text_chars"], "prior_dsml=%d" % f["prior_dsml_replies"])
    print("\nSUCCESSES AFTER FIRST FAILURE")
    for s in out["successes_after_first_failure"]:
        print(s)

if __name__ == "__main__":
    main()
