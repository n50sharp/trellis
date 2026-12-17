#!/usr/bin/env python3
"""Print the v131d analysis.json as compact tables."""
import json

a = json.load(open("scripts/v131d/analysis.json", encoding="utf-8"))
for k in ("n_messages", "n_assistant", "n_failures", "failure_indices",
          "with_call_dsml_indices", "dsml_in_thinking_indices",
          "successes_after_first_failure_count", "max_hist_chars_clean_reply",
          "first_ts", "last_ts"):
    print(k, "=", a[k])

print("\nFIRST FAILURE:")
print(json.dumps(a["first_failure"]))
print("\nLAST SUCCESS BEFORE FIRST FAILURE:")
print(json.dumps(a["last_success_before_first_failure"]))
print("\nLAST SUCCESS OVERALL:")
print(json.dumps(a["last_success_overall"]))

print("\nBUCKETS (history chars at the reply -> replies / DSML-only / DSML+call / clean)")
for b, e in a["buckets"].items():
    print(f"{b:>14} {e}")

print("\nFAIL DETAIL")
for f in a["fail_detail"]:
    print(f["index"], f["ts"][11:19], "hist=", f["hist_chars"], "msgs=", f["hist_msgs"],
          "tool=", f["dsml_tool"], "open=", f["has_opening_tags"], "close=",
          f["has_closing_tags"], "txt=", f["text_chars"],
          "priorDSML=", f["prior_dsml_replies"])

print("\nSUCCESSES AFTER FIRST FAILURE (n=%d)" % len(a["successes_after_first_failure"]))
for s in a["successes_after_first_failure"]:
    print(s["index"], s["ts"][11:19], "hist=", s["hist_chars"], "msgs=", s["hist_msgs"],
          s["tool_calls"], "txt=", s["text_chars"])
