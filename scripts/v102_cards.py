"""Kheira v1.0.2 card script. Cheng 3 Dec: "Fix it quickly as v1.0.2" (D73: the explore skill, live-tested on ryzen, was bypassed).
Items (CHANGELOG rows): D67 blank Edge page when Kheira starts Edge first; D64 add-on stays paired after restart/update;
R106 one approval for Watch/Learn; R107 browser apps always open with the add-on on a minion; D68 Watch/Learn panel scrolls;
D69 last clicked of Open app / Watch/Learn wins.

Usage: python3 scripts/v102_cards.py            (dry run)
       python3 scripts/v102_cards.py --create   (creates the cards, subscribes topic 27249)
"""
import importlib.util, json, os, subprocess, sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CREATE = "--create" in sys.argv
sys_argv0 = list(sys.argv)
spec = importlib.util.spec_from_file_location("v0111", os.path.join(REPO, "scripts/v0111_cards.py"))
sys.argv = ["x"]; m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
S = "aux/packages/mission/static"
P = "aux/packages"
LEARN, UX = ".trail/learnings/**", "docs/ux/v102/**"
COMMON = m.COMMON.replace("docs/v0111-plan.md and ", "").replace("The evidence per item is in the owner's", "The owner's")
F = "cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match"
MTEST = f"{F} --filter @trellis/mission test && echo accept-ok"
ALL = f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/browser-ext --filter @trellis/pane test && echo accept-ok"
LTEST = f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/browser-ext test && echo accept-ok"
ROW = "Read the owner's words and the cause found so far: grep -n -E '^[|] ({ids}) ' CHANGELOG.md."
BRIDGE = ("A new static/*.test.mjs needs a one-line bridge src/ui/<name>.static.test.ts (the package test glob runs only "
          "src/**/*.test.ts), like src/ui/d66.static.test.ts. Tests that already exist outside your owns and assert old behaviour: "
          "list them in your notes instead of leaving them red.")

CARDS = [
 dict(key="d73", who="t3-claude", pts=5, after=[],
  title="D73 (Kheira v1.0.2): exploring from Agent Chat always runs the safe explore session, by time, saved to Learned",
  owns=[f"{P}/mission/src/assist/**", f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn.test.ts",
        f"{P}/aux-node/src/wire_ui_overlord.ts", f"{P}/aux-node/src/wire_ui_overlord.test.ts", f"{P}/aux-node/src/wire_ui_minion.ts",
        f"{P}/aux-node/src/wire_ui_minion.test.ts", f"{P}/aux-node/src/minion_chat.ts", f"{P}/aux-node/src/minion_chat*.test.ts",
        f"{P}/aux-node/src/wire_turns.ts", f"{P}/aux-node/src/wire_turns.test.ts", f"{P}/agent-runtime/src/loop.ts",
        f"{P}/agent-runtime/src/types.ts", f"{P}/agent-runtime/src/*.test.ts",
        f"{P}/tools/src/app_learn.ts", f"{P}/tools/src/app_learn.test.ts", "skills/starter/explore-an-app/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/agent-runtime --filter @trellis/tools test && echo accept-ok",
  steps=["Why (the owner, 3 Dec, after the live test on the main machine): 'Fix it quickly as v1.0.2'. " + ROW.format(ids="D73") +
         " What the live test showed: Mission Control open in Kheira's own browser on the main machine, Agent Chat to the main machine "
         "agent: 'Explore the app that is open in the canvas (Mission Control) for 10 minutes and save what you find as skills.' The agent "
         "never called app_learn start: no approval card, no exploring session, so the exploring guard (mission/src/learn/explore.ts) was "
         "never on; it made 52 unguarded pane actions, wrote 4 skills with its own skill tool into its private skills folder (not Learned "
         "skills), and stopped after 3 minutes at the 50 tool-call cap. Nothing was changed in the app, but the safety rested on the model. "
         "Find code with Trail: trail ask 'assist ask runTurn', trail ask 'agent watch start explore', trail callers exploreCheck, "
         "trail ask 'tool_calls cap per turn'.",
         "Kheira starts the exploring itself. In Agent Chat (overlord and minion chat paths), when the owner's message asks to explore an "
         "app (words like explore / look around / learn this app, with an optional number of minutes; keep the matcher small and tested), "
         "Kheira, not the model: (a) picks the app pane: the app in the canvas the owner is looking at (the canvas list the chat already "
         "sends), else the only owner-opened app pane on that machine; several or none -> a plain chat answer asking which app / to open "
         "one, no turn; (b) starts the agent exploring session through the same service app_learn uses (wire_learn.ts, explore true, "
         "minutes default 10, max 15), which shows the ONE approval card; denied -> plain chat line, stop; (c) only then runs the agent "
         "turn with the explore-an-app skill text and the session id in the prompt, so every pane action already goes through the guard.",
         "Exploring works in every mode: the owner asked for it and approves it, and the guard allows only looking around; drop the "
         "Apprentice-only refusal for explore sessions only (Watch/Learn and Learn API keep their current rule).",
         "Runs by time, not by steps: while an exploring session is active, the agent's turn is not stopped by the tool_calls cap; Kheira "
         "keeps the agent going (a follow-up turn 'keep exploring, N minutes left' when a turn ends early) until the session's time limit "
         "or the agent stops it, with a hard stop at the limit. Other turns keep the profile caps unchanged.",
         "Findings land in Learned skills: during an exploring session, the agent's own skill-writing tool is refused for that session with "
         "'save it with app_learn save', and at the end Kheira stops the session itself if the agent did not and saves what was recorded "
         "(steps + data calls) as a skill named after the app. The closing chat message lists the saved Learned skills by name.",
         "If the agent acts on the app pane while no exploring session is active and the chat asked to explore, that is a bug: add a test "
         "that this cannot happen (the turn starts only after the session started). Update skills/starter/explore-an-app/SKILL.md so it "
         "says Kheira has already started the session (the agent does not call start; it saves and stops).",
         "Tests first: chat 'explore this app for 10 minutes' with one app pane -> one approval, session started with explore true BEFORE "
         "the agent turn; denied -> no turn; two panes -> asks which app; mode operator -> still allowed; a turn that hits 50 tool calls "
         "inside the session is continued until the limit; the skill tool is refused during the session; session end -> Learned skill "
         "saved and named in the chat reply. Run the unit tests in a subagent as your brief says. " + BRIDGE],
  test="chat 'explore this app for 10 minutes' -> one approval, explore session active before the first agent tool call, guard on; deny -> no turn; any mode allowed; tool cap does not end it before the time limit; agent skill writes refused during it; end -> Learned skill saved and listed",
  out="Watch me / Learn API outside exploring; the browser add-on; Open app; any change on effibit01 or ryzen; running a live exploration on a real machine (the orchestrator does that after install)."),
]

def body(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"]]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged first; build on main as it is then).\n\n" if c["after"] else "")
    brief = ('Approved quick fix Kheira v1.0.2 (Cheng 3 Dec: "Fix it quickly as v1.0.2"). '
             'Find code with Trail first (trail ask / callers / skeleton). Tests first. Add a Trail learning. No deploy.')
    return ("\n".join(head) + "\n\n" + brief + "\n\n" + c["title"] + "\n\n" + after + COMMON + "\n\nSteps, in order:\n" + steps +
            "\n\nTest to write first: " + c["test"] + "\n\nOut of scope: " + c["out"] + "\n\n" + m.TAIL + "\n")


def check():
    by = {c["key"]: c for c in CARDS}
    assert len(by) == len(CARDS)
    for c in CARDS:
        assert c["who"] in ("t3-claude", "t3-agy"), c["key"]
        assert all(a in by for a in c["after"]), c["key"]
        assert len(c["title"]) <= 118, (c["key"], len(c["title"]))
        assert c["accept"].endswith("&& echo accept-ok"), c["key"]
        assert LEARN in c["owns"], c["key"]
        prose = body(c).split("\n", 3)[3]
        assert not m.FIELD_TOKENS.search(prose), (c["key"], m.FIELD_TOKENS.search(prose).group(0))
    assert {c["who"] for c in CARDS} <= {"t3-claude", "t3-agy"}


def main():
    rc = m.run_card_mod()
    check()
    ids = {}
    only = [a.split('=',1)[1] for a in sys_argv0 if a.startswith('--only=')]
    for c in CARDS:
        if only and c['key'] not in only: continue
        b = body(c); o, a = rc.parse_card_fields(b)
        assert o == c["owns"] and a == c["accept"], (c["key"], o[:3], a[:60])
        assert rc.resolve_repo(b, "/x") == REPO, c["key"]
        if not CREATE:
            print(f"{c['key']:<7} {c['who']:<9} {c['pts']}pt {len(o):>2} owns after {c['after']} | {c['title']}"); continue
        cmd = ["hermes", "kanban", "--board", "trellis-harness", "create", c["title"][:118], "--assignee", c["who"],
               "--workspace", "dir:" + REPO, "--body", b, "--json"]
        if c["after"]:
            cmd[-1:-1] = ["--initial-status", "blocked"]
        p = subprocess.run(cmd, capture_output=True, text=True)
        tid = json.loads(p.stdout[p.stdout.index("{"):])["id"]; ids[c["key"]] = tid
        if c["after"]:
            subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "comment", tid,
                            "Blocked: waits for the v1.0.2 card(s) " + ", ".join(f"{k} ({ids.get(k, '?')})" for k in c["after"]) +
                            " to merge first (they edit the same files). Unblock after their merge."], capture_output=True)
        s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
                            "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
                            "--delivery-mode", "notify+wake", tid], capture_output=True).returncode
        print(c["key"], tid, c["who"], "blocked" if c["after"] else "ready", "sub", s)
    if not CREATE:
        print(f"{len(CARDS)} cards; every body parsed (owns, accept, repo) - dry run only, nothing created")


if __name__ == "__main__":
    main()
