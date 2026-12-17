#!/usr/bin/env python3
"""v131d: exact DSML shape of every offending reply (opening tags present/absent)."""
import json

PATH = "docs/e2e-effibit01/2026-12-17/session5-events-17dec.json"
FW = "\uff5c"
open_calls = "<" + FW + "DSML" + FW + "tool_calls"
close_calls = "</" + FW + "DSML" + FW + "tool_calls"
open_invoke = "<" + FW + "DSML" + FW + "invoke"
close_invoke = "</" + FW + "DSML" + FW + "invoke"

doc = json.load(open(PATH, encoding="utf-8"))
msgs = doc["messages"]

for i, m in enumerate(msgs):
    if m.get("kind") != "assistant_msg":
        continue
    blocks = m.get("content") or []
    text = "\n".join(b.get("text", "") for b in blocks if b.get("type") == "text")
    if (FW + "DSML" + FW) not in text:
        continue
    ncalls = len([b for b in blocks if b.get("type") == "toolCall"])
    first = next((ln for ln in text.splitlines() if FW + "DSML" + FW in ln), "")
    print(f"idx={i} calls={ncalls} chars={len(text)} "
          f"open_calls={open_calls in text} close_calls={close_calls in text} "
          f"open_invoke={open_invoke in text} invoke_name={'invoke name=\"' in text} "
          f"close_invoke={close_invoke in text} ascii_pipe={'|' in text}")
    print("   first markup line:", first[:110])
    if ncalls:
        print("   real calls:", [(c.get('name'), c.get('id')) for c in blocks if c.get('type') == 'toolCall'])
