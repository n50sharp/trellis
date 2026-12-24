"""v0.11.2 add-on card R89 (Cheng 1 Dec: "Another change to v0.11.2, the overlord agent chat combine the Agent and machine
into one list. Also use agent name (machine name).").

Usage: python3 scripts/v0112_r89_card.py            (dry run: checks the body parses)
       python3 scripts/v0112_r89_card.py --create   (creates the card blocked on the barge-in card, subscribes topic 27249)
"""
import importlib.util, json, os, subprocess, sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CREATE = "--create" in sys.argv
spec = importlib.util.spec_from_file_location("v0112", os.path.join(REPO, "scripts/v0112_cards.py"))
argv = sys.argv; sys.argv = ["x"]; v = importlib.util.module_from_spec(spec); spec.loader.exec_module(v); sys.argv = argv
P = "aux/packages"
WAIT_FOR = "t_067c1bbb"  # R77 barge-in card also edits assist-panel.mjs

CARD = dict(key="talkone", who="t3-agy", after=["barge (t_067c1bbb)"],
 title="R89 (v0.11.2): overlord Agent Chat: one 'Talk to' list instead of Agent + Machine, each entry 'agent name (machine name)'",
 owns=[f"{P}/mission/static/assist-panel.mjs", f"{P}/mission/static/assist-panel.css", f"{P}/mission/static/assist-panel.test.mjs",
       f"{P}/mission/src/ui/r89.static.test.ts", f"{P}/mission/src/assist/api.ts", f"{P}/mission/src/assist/assist.ts",
       f"{P}/mission/src/assist/r89.test.ts", f"{P}/mission/src/chat/api.ts", "docs/ux/v0112/**", ".trail/learnings/**"],
 accept=v.MISSION_TEST.format(f="--filter @trellis/mission --filter @trellis/aux-node"),
 steps=["Owner's words (CHANGELOG R89): 'the overlord agent chat combine the Agent and machine into one list. Also use agent name (machine name).'",
        "Today (R59, static/assist-panel.mjs drawTalk) the overlord Agent Chat shows two pull-downs side by side: Agent (Chat agent, Mission agent, "
        "Machine agent, Task agents group) and Machine (Choose a machine, online machines, offline ones disabled). Replace them with ONE native "
        "pull-down labelled 'Talk to'. Keep the layout and the existing look of the select (at-select); content and layout only, no new design.",
        "Every entry reads '<agent name> (<machine name>)': the overlord's own Chat agent and the Mission agent with the overlord's machine name "
        "(e.g. 'Chat agent (ryzen)', 'Mission agent (ryzen)'); each machine's own agent with that machine's name (e.g. 'Chat agent (effibit01)'); each "
        "task agent with the machine it runs on (e.g. 'Checker (effibit01)'). Use the real agent name when the server knows it (the agent profile "
        "that will answer on that machine); fall back to 'Chat agent' only when it does not. If a target list or the task agents list lacks the "
        "agent name or machine name today, add it to the JSON the panel already reads (assist targets in assist/api.ts / assist.ts, task agents in "
        "chat/api.ts GET /chat/agents); additive fields only, nothing renamed.",
        "Order: Chat agent (overlord) first and selected by default, then Mission agent (keep '(recommended)' when it is), then machines' own agents "
        "(online first, offline ones shown disabled with ' - offline'), then task agents in an optgroup 'Task agents' with ' - running' or their state. "
        "Picking an entry does exactly what picking the same agent/machine pair does today (pickTalk); keep R62 (a kept choice stays visible "
        "when a refresh drops it, shown offline) and the R59 fix (a poll that changes nothing does not rebuild the list, so an open list stays open). "
        "The offline banner, @mention hint and the minion page's single 'Chat agent' pill keep working; the minion page is unchanged.",
        v.MINION_NOTE, v.SHOTS],
 test="the overlord panel renders exactly one select (aria-label 'Talk to') and no Agent/Machine selects; with an overlord 'ryzen', online "
      "'effibit01', offline 'mn' and a running task agent 'Checker' on effibit01 the options read 'Chat agent (ryzen)', 'Mission agent (ryzen)', "
      "'Chat agent (effibit01)', 'Chat agent (mn) - offline' (disabled), 'Checker (effibit01) - running'; picking each calls the same talk target "
      "as before; an unchanged poll keeps the same select element; at 390x844 the select and the chat input do not overlap.",
 out="the minion page picker; Talk/voice code; chat routing on the server side beyond adding name fields.")


def main():
    rc = v.m.run_card_mod()
    b = v.body(CARD); o, a = rc.parse_card_fields(b)
    assert o and a.endswith("accept-ok")
    if not CREATE:
        print(CARD["key"], CARD["who"], len(o), "owns"); print(b[:400]); return
    cmd = ["hermes", "kanban", "--board", "trellis-harness", "create", CARD["title"][:118], "--assignee", CARD["who"],
           "--workspace", "dir:" + REPO, "--initial-status", "blocked", "--body", b, "--json"]
    p = subprocess.run(cmd, capture_output=True, text=True)
    tid = json.loads(p.stdout[p.stdout.index("{"):])["id"]
    subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "comment", tid,
                    f"Blocked: waits for the v0.11.2 card(s) barge ({WAIT_FOR}) to merge first (they edit the same files). Unblock after their merge."],
                   capture_output=True)
    s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram", "--chat-id=" + os.environ["KHEIRA_TG_CHAT"],
                        "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group", "--delivery-mode", "notify+wake", tid],
                       capture_output=True).returncode
    print(CARD["key"], tid, CARD["who"], "blocked", "sub", s)


if __name__ == "__main__":
    main()
