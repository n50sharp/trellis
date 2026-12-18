#!/usr/bin/env python3
"""k62a: count what each reply looks like (run_k62a.py output dir + the aux log slice), one row per reply.

Usage: analyze_k62a.py <out-dir> [aux-log-slice]   -> prints a Markdown table and writes <out-dir>/replies.json

Per reply: seconds, model calls, step lines, and in the text the owner reads: Markdown tables, **bold** spans, bullet lines,
numbered lines, ### headings, characters, lines. Overlord: the agent message of the turn. Mission: every agent/system
line of the mission chat (the step lines "Step N of M · ..." and the closing report), counted together and the longest one.
"""
import glob
import json
import os
import re
import sys

OUT = sys.argv[1]
LOG = sys.argv[2] if len(sys.argv) > 2 else None


def fmt_counts(text):
    lines = text.split("\n")
    tables, i = 0, 0
    while i < len(lines):
        if lines[i].strip().startswith("|") and i + 1 < len(lines) and re.match(r"^\s*\|?\s*:?-{3,}", lines[i + 1]):
            tables += 1
            i += 2
            while i < len(lines) and lines[i].strip().startswith("|"):
                i += 1
            continue
        i += 1
    return {
        "tables": tables,
        "table_rows_inline": len(re.findall(r"\|\s*:?-{3,}:?\s*\|", text)) if tables == 0 else 0,  # a table flattened into one line
        "bold": len(re.findall(r"\*\*[^*\n]+\*\*", text)),
        "bullets": sum(1 for l in lines if re.match(r"^\s*[-*•]\s+\S", l)),
        "numbered": sum(1 for l in lines if re.match(r"^\s*\d+[.)]\s+\S", l)),
        "headings": sum(1 for l in lines if re.match(r"^\s*#{1,6}\s+\S", l)),
        "chars": len(text),
        "lines": len([l for l in lines if l.strip()]),
    }


def timings():
    """assist timing lines of the log slice, in time order."""
    out = []
    if not LOG or not os.path.exists(LOG):
        return out
    for l in open(LOG, encoding="utf-8", errors="replace"):
        if '"assist timing"' not in l:
            continue
        try:
            j = json.loads(l[l.index("{"):])
        except Exception:
            continue
        out.append(j)
    return out


def overlord_row(path, tlines):
    rows = [json.loads(x) for x in open(path, encoding="utf-8") if x.strip()]
    send = next(r for r in rows if r["kind"] == "send")
    end = next((r for r in rows if r["kind"] == "end"), {})
    agent = [r["msg"] for r in rows if r["kind"] == "msg" and r["msg"].get("role") != "owner"]
    text = agent[-1].get("text", "") if agent else ""
    steps = [r["step"] for r in rows if r["kind"] == "step"]
    actions = [s for s in steps if s.get("kind") == "action"]
    failed = [s for s in steps if s.get("kind") == "result" and s.get("ok") is False]
    # the assist timing line written after the send, before the end
    t0, t1 = send["t"][:19], (end.get("t") or "9999")[:19]
    tl = [j for j in tlines if t0 <= j.get("ts", "")[:19] <= t1 + "Z" and j.get("screen") == "operate"]
    model_calls = sum(len(j.get("model_ms") or []) for j in tl)
    run_turn_s = round(sum(j.get("run_turn_ms", 0) for j in tl) / 1000, 1) if tl else None
    return {"label": os.path.basename(path)[:-6], "side": "overlord", "seconds": end.get("elapsed_s"), "run_turn_s": run_turn_s,
            "model_calls": model_calls if tl else None, "timing_lines": len(tl), "step_lines": len(actions), "failed_steps": len(failed),
            "text": text, **fmt_counts(text)}


def mission_row(path):
    rows = [json.loads(x) for x in open(path, encoding="utf-8") if x.strip()]
    created = next(r for r in rows if r["kind"] == "created")
    end = next((r for r in rows if r["kind"] == "end"), {})
    msgs = [r["msg"] for r in rows if r["kind"] == "msg"]
    agent = [m for m in msgs if (m.get("role") or m.get("kind")) not in ("owner",)]
    texts = [str(m.get("text") or "") for m in agent]
    step_lines = [t for t in texts if re.match(r"^Step \d+ of \d+ · ", t)]
    results = [t for t in step_lines if " · result: " in t]
    allt = "\n".join(texts)
    longest = max(texts, key=len) if texts else ""
    return {"label": os.path.basename(path)[:-6], "side": "mission", "mission_id": created.get("mission_id"), "seconds": end.get("elapsed_s"),
            "end_state": end.get("state"), "messages": len(texts), "step_lines": len(step_lines), "result_lines": len(results),
            "longest": longest, "text": allt, **fmt_counts(allt)}


tl = timings()
rows = []
for p in sorted(glob.glob(os.path.join(OUT, "O-*.jsonl"))):
    rows.append(overlord_row(p, tl))
for p in sorted(glob.glob(os.path.join(OUT, "M-*.jsonl"))):
    rows.append(mission_row(p))
json.dump(rows, open(os.path.join(OUT, "replies.json"), "w"), indent=1, ensure_ascii=False)
cols = ["label", "seconds", "run_turn_s", "model_calls", "step_lines", "failed_steps", "end_state", "messages", "tables", "table_rows_inline",
        "bold", "bullets", "numbered", "headings", "chars", "lines"]
print("| " + " | ".join(cols) + " |")
print("|" + "---|" * len(cols))
for r in rows:
    print("| " + " | ".join("" if r.get(c) is None else str(r.get(c)) for c in cols) + " |")
