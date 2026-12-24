"""Kheira v1.0.3 card script. Cheng 3 Dec: "go" for the 9-item batch: D74 D75 D77 D78 (exploring), D76 R109 D63 D71 (add-on chat), R102 (canvas background), D72 (installed browser app window).
Items (CHANGELOG rows): D67 blank Edge page when Kheira starts Edge first; D64 add-on stays paired after restart/update;
R106 one approval for Watch/Learn; R107 browser apps always open with the add-on on a minion; D68 Watch/Learn panel scrolls;
D69 last clicked of Open app / Watch/Learn wins.

Usage: python3 scripts/v103_cards.py            (dry run)
       python3 scripts/v103_cards.py --create   (creates the cards, subscribes topic 27249)
"""
import importlib.util, json, os, subprocess, sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CREATE = "--create" in sys.argv
sys_argv0 = list(sys.argv)
spec = importlib.util.spec_from_file_location("v0111", os.path.join(REPO, "scripts/v0111_cards.py"))
sys.argv = ["x"]; m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
S = "aux/packages/mission/static"
P = "aux/packages"
LEARN, UX = ".trail/learnings/**", "docs/ux/v103/**"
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
 dict(key="explore", who="t3-claude", pts=8, after=[],
  title="D77 D78 D74 (Kheira v1.0.3): exploring uses the app the owner sees, asks once, never a hidden pane, real app name",
  owns=[f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/mission/src/assist/**", f"{P}/mission/src/learn/**",
        f"{P}/aux-node/src/wire_ui_minion.ts", f"{P}/aux-node/src/wire_ui_minion*.test.ts", f"{P}/aux-node/src/wire_ui_overlord.ts",
        f"{P}/aux-node/src/wire_ui_overlord*.test.ts", f"{P}/aux-node/src/minion_chat.ts", f"{P}/aux-node/src/minion_chat*.test.ts",
        f"{P}/aux-node/src/skills_home.ts", f"{P}/aux-node/src/skills_home*.test.ts", f"{P}/aux-node/src/browser_ext.ts",
        f"{P}/aux-node/src/browser_ext*.test.ts", f"{P}/tools/src/app_learn.ts", f"{P}/tools/src/app_learn*.test.ts",
        "skills/starter/explore-an-app/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools test && echo accept-ok",
  steps=["Why (the owner, 3 Dec, effibit01 minion, God's Eye View at 127.0.0.1:42003, explore asked in the browser add-on chat): "
         "'there is again 2 approval instead of 1', 'the exploring is not working as i don't see anything on the screen and only 1 skill is "
         "added', 'why the skill is not God eye view but 127.0.0.1 as the name'. Also D74 from the ryzen test (skills filed under the web "
         "address, not Mission Control). " + ROW.format(ids="D74|D77|D78") + " Find code with Trail: trail ask 'explore chat start session', "
         "trail callers startWatch, trail ask 'install starter skills once', trail ask 'browser tab pane actor'.",
         "What the effibit01 tool log showed (agent missioner, session minion-page): Kheira's own explore path (explore_chat, D73) was NOT "
         "used for the add-on chat on a minion - the agent called app_learn start itself, following the v1.0.1 explore-an-app text still on "
         "the machine (installStarterSkills copies a starter skill once and never refreshes it); start on the attached add-on tab was refused "
         "('exploring works on the app panes you open, not on browser tabs'); the agent opened its OWN pane of the app (pane_open, not on "
         "the owner's canvas); start timed out after 180 s (E_TIMEOUT) because the owner could not answer in the add-on; every later start "
         "on that pane failed E_CONFLICT 'already watching you in this app' left by the timed-out start, while stop said 'not learning'; "
         "the agent opened a second hidden pane and explored there 15 min out of the owner's sight; the skills took the pane title "
         "'127.0.0.1:42003' as the app name. Two approvals were shown each time (run:2+run:3, run:4+run:5).",
         "Fix, all of it: (a) the add-on side panel chat (screen browser) and the minion page chat go through Kheira's explore path "
         "(matchExplore -> createExploreChat) exactly like the overlord Agent Chat; widen matchExplore for phrasings like 'use exploring skill "
         "to explore <app>' (tests with the owner's two exact sentences). (b) Exploring runs on the app the owner sees: the add-on chat's "
         "attached tab (support exploring on a browser_ext pane: the guard and step recording wrap the add-on tab's actions the same way as a "
         "Kheira pane, downloads refused through the add-on or, if impossible there, the exploring refuses file links by href) or the "
         "canvas pane; never a pane the agent opens itself - while an exploring session is active for a chat, pane_open from that agent is "
         "refused with a plain reason. (c) One approval: app_learn start never raises a second approval while Kheira has started or is "
         "starting exploring for that chat or pane (answer with the running session); a start that times out or is aborted withdraws its "
         "approval card and leaves no 'already watching' behind (tests: timeout then start again -> one card, no conflict). (d) Starter "
         "skills refresh: a shipped starter skill whose text changed replaces the machine's copy unless the owner edited that copy (keep a "
         "hash of the shipped text in the starter marker file; owner-edited copies stay). (e) The app name: a skill takes the app's real "
         "name - the name given at Open app, else the page title (not an address-like title), else the host; never '127.0.0.1:42003' when a "
         "title exists.",
         "Tests first for (a)-(e), each with the owner's case. Run the unit tests in a subagent as your brief says. " + BRIDGE],
  test="add-on chat 'use exploring skill to explore the god eye view' on a minion -> Kheira's explore path, ONE approval, session on the attached tab; agent pane_open refused during it; timed-out start -> card withdrawn, no conflict on retry; changed starter skill replaces an unedited copy, keeps an edited one; skill named God's Eye View (title) not 127.0.0.1:42003",
  out="Approve/Deny buttons in the add-on chat and its Thinking line (card addon); the Watch/Learn panel and canvas display (card expui); any change on effibit01 or ryzen."),
 dict(key="expui", who="t3-agy", pts=3, after=["explore"],
  title="D75 D78 (Kheira v1.0.3): pages show when exploring ends without a reload; any pane an agent opens shows on the canvas",
  owns=[f"{S}/learn.mjs", f"{S}/learn.css", f"{S}/operate.mjs", f"{S}/minion-operate.mjs", f"{S}/canvas-slots.mjs", f"{P}/mission/src/canvasstate/**",
        f"{P}/mission/src/ui/**", f"{S}/*.test.mjs", UX, LEARN],
  accept=MTEST,
  steps=["Why (the owner, 3 Dec, ryzen, after exploring ended and saved): 'But the learning is still ongoing and not stop' - the open page "
         "kept showing it running until a reload ('Reloaded it ok now'). And on effibit01 the agent explored in a pane that never showed on "
         "the canvas ('i don't see anything on the screen'). " + ROW.format(ids="D75|D78") + " Find code with Trail: trail ask 'watch learn "
         "panel status poll', trail ask 'agent opened pane canvas'.",
         "D75: the Watch/Learn panel and the canvas badge follow the session's end by themselves: while a session shows as running, keep "
         "polling its status (the existing learn status routes) and switch to the ended view (saved skills listed) when it ends, also when "
         "Kheira or the time limit ended it. D78 display part: a pane an agent opens on a machine (pane_open, source mission_task or agent) "
         "shows in that machine's canvas pane picker and is put on the canvas when the canvas is empty or shows the same app, on the "
         "Operation page and the minion page, so the owner sees what the agent does.",
         "Tests first with a fake API: running -> ended without reload; agent-opened pane appears in the picker and on an empty canvas. "
         "Screenshots of both at 1440x900 under docs/ux/v103/. Run the unit tests in a subagent as your brief says. " + BRIDGE],
  test="panel shows running then ended+saved without reload when status flips; agent-opened pane listed and shown on an empty canvas (Operation and minion page)",
  out="the explore backend (card explore); the add-on (card addon); any change on effibit01 or ryzen."),
 dict(key="addon", who="t3-claude", pts=5, after=["explore"],
  title="D76 R109 D63 D71 (Kheira v1.0.3): Approve/Deny and Thinking in the add-on chat, Thinking on minion page",
  owns=[f"{P}/browser-ext/src/sidepanel.ts", f"{P}/browser-ext/src/sidepanel_api.ts", f"{P}/browser-ext/src/sidepanel*.test.ts",
        f"{P}/browser-ext/test/**", f"{P}/browser-ext/static/sidepanel.html", f"{P}/browser-ext/static/sidepanel.css", f"{P}/browser-ext/static/manifest.json",
        f"{P}/mission/src/browserext/**", f"{P}/mission/src/minionui/**", f"{S}/assist-panel.mjs", f"{S}/assist-panel.css", f"{S}/assist-panel*.test.mjs",
        f"{P}/mission/src/ui/**", f"{P}/aux-node/src/panes.ts", f"{P}/aux-node/src/panes*.test.ts", LEARN],
  accept=LTEST,
  steps=["Why (the owner, 3 Dec): 'the approval goes to minion chat instead of the browser extension as that the place i ask' (approved: "
         "'Go with 1'); 'add it the thinking word like the main kheira for the browser extension chat when the agent is processing' and "
         "'Same for the minion chat as well if the thinking is missing'. Also D63 wording and D71 (review note). " + ROW.format(ids="D76|R109|D63|D71") +
         " Find code with Trail: trail ask 'side panel render chat', trail ask 'chat approval decide node route', trail ask 'assist working flag'.",
         "D76: the add-on side panel chat shows approval messages of its own chat (messages with an approval field from GET /mission/api/assist "
         "screen browser) with Approve and Deny, decided through the node's own approval route with the add-on's session token (add the "
         "route in mission/src/browserext if the token cannot use the existing one); the same approval still shows on the Kheira pages; the "
         "first answer wins and both views update to 'Approved by ... at HH:MM' / 'Denied'. R109: while a message is being answered, the "
         "side panel shows the same 'Thinking…' line as assist-panel.mjs; and the minion page chat shows it too: if the minion's GET "
         "/mission/api/assist never sets working, make it (minionui), so the shared assist-panel shows Thinking there. D63: an out-of-date "
         "add-on gets 'The browser add-on is out of date: update it' instead of 'did not answer'. D71: the add-on pairing file goes in the "
         "folder given with --aux-state (panes.ts passes the state dir to the browser add-on service). Bump the add-on version in manifest.json.",
         "Tests first: approval message -> buttons -> decide call with the token, both views update, first answer wins; Thinking shown "
         "between send and answer in the side panel and on the minion page; old add-on -> new wording; pairing file under --aux-state. Run "
         "the unit tests in a subagent as your brief says. " + BRIDGE],
  test="side panel renders Approve/Deny for its chat's approval and decides via node route; first answer wins; Thinking shown in side panel and minion chat while waiting; out-of-date add-on wording; pairing file under --aux-state",
  out="exploring itself (card explore); the Watch/Learn panel (card expui); any change on effibit01 or ryzen."),
 dict(key="bg", who="t3-agy", pts=2, after=[],
  title="R102 (Kheira v1.0.3): the canvas page uses the pyramid picture, clearly visible, text still readable",
  owns=[f"{P}/canvas/static/**", f"{P}/canvas/src/**", "docs/ux/v103/**", LEARN],
  accept=f"{F} --filter @trellis/canvas test && echo accept-ok",
  steps=["Why (the owner, 2 Dec): 'can swap this for the background for trellis' then 'it is, just brighter than the earlier one was too "
         "dark and can't really see' (the canvas page). " + ROW.format(ids="R102") + " Find code with Trail: trail ask 'canvas page background'.",
         "Swap the canvas page background (canvas/static/index.html via theme/ember.css, today assets/bg-shapes-final.webp under a 0.62-0.80 "
         "dark overlay) for the pyramid picture the mission pages use (img/startup.jpg; copy it into the canvas static assets if the canvas "
         "server cannot reach the mission's), with a much lighter overlay so the picture is clearly visible; keep all text readable (add a "
         "local backdrop behind text blocks if needed).",
         "Tests first (the page references the pyramid file, overlay alpha <= 0.45). Screenshots at 1440x900 and 1280x720 under "
         "docs/ux/v103/, checked for readability. Run the unit tests in a subagent as your brief says."],
  test="canvas page background is the pyramid picture with a light overlay (alpha <= 0.45); text readable in screenshots",
  out="the mission pages; any change on effibit01 or ryzen."),
 dict(key="d72", who="t3-claude", pts=2, after=[],
  title="D72 (Kheira v1.0.3): an installed Edge/Chrome app attaches its own window, never the newest other app window",
  owns=[f"{P}/mission/src/openapp/browser_app.ts", f"{P}/mission/src/openapp/browser_app*.test.ts", f"{P}/mission/src/openapp/auto.ts",
        f"{P}/mission/src/openapp/auto*.test.ts", LEARN],
  accept=MTEST,
  steps=["Why (review note on R107): when Kheira starts an installed Edge/Chrome app and cannot tell which new app window it is, it "
         "attaches the newest app window, which could be a different app. " + ROW.format(ids="D72") + " Find code with Trail: trail ask "
         "'installed browser app window attach', trail callers openBrowserApp.",
         "Match the window by the app id (the --app-id of the command line: the add-on reports the tab's app or the window's app URL/manifest "
         "scope where available) or by the app's start address; when no window matches within the wait, attach nothing and say plainly "
         "that the app opened but Kheira could not tell its window, never the newest other window.",
         "Tests first: two app windows open, the started one is picked by app id/start address; no match -> plain message, nothing "
         "attached. Run the unit tests in a subagent as your brief says."],
  test="two installed-app windows: the started app's window is attached by id/start address; no match -> nothing attached, plain message",
  out="everything else; any change on effibit01 or ryzen."),
 dict(key="ownopen", who="t3-claude", pts=2, after=[],
  title="D78b (Kheira v1.0.3): owner's Open app works while the agent explores; a tab's skill uses its page title",
  owns=[f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why (review of the D77/D78 card, approved scope of the owner's 3 Dec 'go'): while an exploring session runs, the guard patched onto "
         "ctl.open in aux-node/src/wire_learn.ts refuses every open on that pane controller, and the minion page's own Open app calls "
         "panes.open with the node's default agent id (mission/src/openapp/minion.ts), so the OWNER's Open app (and an overlord open_app) "
         "is refused for up to 15 minutes with the agent-voice line 'I am exploring X for the owner right now'. Only the exploring "
         "agent's own pane_open must be refused. Second: for an add-on tab the skill's app name comes only from the tab title; when that "
         "title is address-like (127.0.0.1:42003) the page title from the add-on snapshot 'Page:' line must be used before the host. "
         + ROW.format(ids="D78") + " Find code with Trail: trail ask 'explore guard ctl.open', trail callers appDisplayName.",
         "Fix: tell the agent's pane_open apart from the owner's or overlord's open by the request's source (the pane tool path / "
         "principal or an explicit source flag the owner's Open app path already passes), not by the agent id; refuse only the agent "
         "path. Naming: prefer the snapshot page title when the tab title is address-like.",
         "Tests first: exploring active -> owner Open app on the same machine opens; agent pane_open refused; tab titled 127.0.0.1:42003 "
         "with page title God's Eye View -> skill under God's Eye View. Run the unit tests in a subagent as your brief says."],
  test="exploring active: owner Open app opens, agent pane_open refused; address-like tab title + page title God's Eye View -> skill named God's Eye View",
  out="the add-on side panel (card addon); pages (card expui); any change on effibit01 or ryzen."),
]

def body(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"]]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged first; build on main as it is then).\n\n" if c["after"] else "")
    brief = ('Approved Kheira batch v1.0.3 (Cheng 3 Dec: "go"). '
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
                            "Blocked: waits for the v1.0.3 card(s) " + ", ".join(f"{k} ({ids.get(k, '?')})" for k in c["after"]) +
                            " to merge first (they edit the same files). Unblock after their merge."], capture_output=True)
        s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
                            "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
                            "--delivery-mode", "notify+wake", tid], capture_output=True).returncode
        print(c["key"], tid, c["who"], "blocked" if c["after"] else "ready", "sub", s)
    if not CREATE:
        print(f"{len(CARDS)} cards; every body parsed (owns, accept, repo) - dry run only, nothing created")


if __name__ == "__main__":
    main()
