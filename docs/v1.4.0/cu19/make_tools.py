import json, os
d = os.path.dirname(os.path.abspath(__file__))
names = ["memory_manage", "skill_health", "take_work", "recall", "remember", "history_search",
         "history_grep", "history_expand", "skills_list", "skill_view", "skill_manage", "notes",
         "escalate", "escalation_status", "pane_open", "pane_snapshot", "pane_act", "pane_lease",
         "pane_list", "canvas_show", "app_op", "desktop_snapshot", "desktop_act", "app_learn",
         "change_propose", "vision_analyze"]
assert len(names) == 26
def tools(prefix=""):
    return [{"name": prefix + n,
             "description": "Kheira tool " + n + " (schema placeholder).",
             "input_schema": {"type": "object", "properties": {}}} for n in names]
for label, prefix in [("bare", ""), ("prefix", "mcp__kheira__"), ("prefix-hermes", "mcp__hermes__")]:
    body = {"max_tokens": 64000, "tools": tools(prefix)}
    with open(os.path.join(d, "tools-" + label + ".json"), "w") as f:
        json.dump(body, f)
man = [{"name": n, "description": "Kheira tool " + n + " (schema placeholder).",
        "inputSchema": {"type": "object", "properties": {}}} for n in names]
with open(os.path.join(d, "manifest-prefix.json"), "w") as f:
    json.dump(man, f)
print("wrote", len(names), "tools")
