"""Kheira v1.0.1 card script. Cheng 3 Dec: "Let start the build v1.0.1".
Items (CHANGELOG rows): D67 blank Edge page when Kheira starts Edge first; D64 add-on stays paired after restart/update;
R106 one approval for Watch/Learn; R107 browser apps always open with the add-on on a minion; D68 Watch/Learn panel scrolls;
D69 last clicked of Open app / Watch/Learn wins.

Usage: python3 scripts/v101_cards.py            (dry run)
       python3 scripts/v101_cards.py --create   (creates the cards, subscribes topic 27249)
"""
import importlib.util, json, os, subprocess, sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CREATE = "--create" in sys.argv
sys_argv0 = list(sys.argv)
spec = importlib.util.spec_from_file_location("v0111", os.path.join(REPO, "scripts/v0111_cards.py"))
sys.argv = ["x"]; m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
S = "aux/packages/mission/static"
P = "aux/packages"
LEARN, UX = ".trail/learnings/**", "docs/ux/v101/**"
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
 dict(key="addon", who="t3-claude", pts=5, after=[],
  title="D67 D64 (Kheira v1.0.1): no empty Edge page when Kheira starts Edge; the add-on stays paired after a restart",
  owns=[f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext.test.ts", f"{P}/mission/src/browserext/service.ts",
        f"{P}/mission/src/browserext/browserext.test.ts", f"{P}/mission/src/browserext/pairing_store.ts",
        f"{P}/mission/src/browserext/pairing_store.test.ts", f"{P}/browser-ext/src/background.ts", f"{P}/browser-ext/src/session_client.ts",
        f"{P}/browser-ext/src/session_client.test.ts", f"{P}/browser-ext/src/open_tab.ts", f"{P}/browser-ext/src/open_tab.test.ts",
        f"{P}/browser-ext/static/manifest.json", f"{P}/pane/src/desktop/**", LEARN],
  accept=ALL,
  steps=["Why (the owner, 3 Dec, on a minion with the add-on paired, Open app with the real-browser box ticked): 'It just open an empty "
         "page in the external browser.' / 'It work on the second time, but why it start a new browser page first'. And D64: every "
         "Kheira restart or update drops the add-on pairing, so the owner must pair again each time. " + ROW.format(ids="D67|D64") +
         " Find code with Trail: trail ask 'open tab real browser start browser', trail callers startRealBrowser, trail ask 'pairing session ttl'.",
         "D67 cause: when no add-on session is connected, BrowserExtService.openTab calls launchBrowser (startRealBrowser in "
         "aux-node browser_ext.ts), which starts Edge on its empty start page, then waits up to 45 s for the add-on and only then asks it "
         "to open the address in another tab; when the add-on is slow to wake, the empty page is all the owner sees. Fix: when Kheira "
         "has to start the browser, start it ON the requested address (the address as the browser's start argument), then, when the "
         "add-on connects, attach THAT tab (find it by address) instead of opening a second one. If the add-on never connects in time, "
         "the page is still open in the real browser and the answer says the add-on did not connect (no empty page ever). Also make the "
         "add-on say hello as soon as its service worker starts (background.ts) so a just-started browser connects fast.",
         "D64: pairing survives a Kheira restart or update. Keep the paired session on disk on that machine (pairing_store.ts, a file "
         "in the node's existing data folder; store only a hash of the session secret, file readable by the owner account only), load it "
         "at start, and let the add-on reconnect with the secret it already holds (session_client.ts: on a dropped connection, retry with "
         "backoff and reuse the stored session before asking for a new pairing). A pairing ends only when the owner unpairs or after 7 "
         "days with no connection (replace the 12-hour limit). Bump the add-on version in manifest.json.",
         "Tests first: openTab with no session -> launchBrowser receives the address, the later-connected add-on's existing tab with "
         "that address is attached (no open_tab sent); add-on never connects -> answer says so, no throw that leaves an empty page; "
         "service restart with the store -> the old session token is accepted; 7 days idle -> refused; unpair clears the store. "
         "Run the unit tests in a subagent as your brief says." + " " + BRIDGE],
  test="openTab with no add-on: browser started with the address, existing tab attached, no second tab; restart keeps the pairing (store reload accepts the token); 7-day idle and unpair end it",
  out="Watch/Learn approvals (card R106); installed browser apps (card R107); page layout (card ui); any change on effibit01 or ryzen."),
 dict(key="ui", who="t3-agy", pts=2, after=[],
  title="D68 D69 (Kheira v1.0.1): Watch/Learn panel scrolls when long; the last clicked of Open app and Watch/Learn wins",
  owns=[f"{S}/**", f"{P}/mission/src/ui/**", UX, LEARN],
  accept=MTEST,
  steps=["Why (the owner, 3 Dec, minion page): 'In a normal mode watch and learn may have many skills but it too long to be showed in a "
         "normal screen mode and there is no scroll bar to scroll down. Also when watch and click is selected. You cannot unselect by "
         "clicking on open app.' then 'No i meant the the latest action should close the panel and open the new panel'. "
         + ROW.format(ids="D68|D69") + " Find code with Trail: trail ask 'watch learn panel skills list', trail skeleton "
         "aux/packages/mission/static/learn.mjs, trail ask 'open app panel toggle minion page'.",
         "D68: in a normal window (1440x900 and also 1280x720, not full screen) the Watch/Learn panel with 25 saved skills must fit inside "
         "the window and scroll (a visible scroll bar); nothing is cut off below the screen. learn.css already sets max-height and "
         "overflow on the panel, yet it does not scroll on the live minion page: find why (a parent with overflow hidden, a fixed "
         "height, or the list growing outside the scroll box) and fix it on both pages (minion-operate.html and operate.html).",
         "D69: Open app and Watch/Learn panels: the last button clicked wins. Clicking Open app while Watch/Learn is open closes "
         "Watch/Learn and opens Open app, and the other way round; only one of the two panels is ever open. Clicking the open panel's own "
         "button still closes it. Same on both pages. A running Watch/Learn recording keeps running when its panel is closed (only the "
         "panel closes).",
         "Tests first (static tests with a fake DOM, through a bridge file): panel scroll box limited to the window height with 25 "
         "skills; open Watch/Learn then click Open app -> Watch/Learn closed, Open app open; and back. Then check in chrome-headless-shell "
         "on both pages and commit screenshots (1440x900 and 1280x720, 25 skills) under docs/ux/v101/. Run the unit tests in a subagent "
         "as your brief says. " + BRIDGE],
  test="25 skills -> learn panel scrollHeight > clientHeight and its bottom inside the window; Watch/Learn open + Open app click -> only Open app open, and back",
  out="the approval cards of Watch/Learn (card R106); what Open app does with browser apps (card R107); any change on effibit01 or ryzen."),
 dict(key="r106", who="t3-agy", pts=3, after=["ui"],
  title="R106 (Kheira v1.0.1): Watch/Learn asks for one approval, not two, in the browser add-on and on the pages",
  owns=[f"{P}/mission/src/learn/**", f"{P}/mission/src/browserext/http.ts", f"{P}/mission/src/browserext/http.test.ts",
        f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn.test.ts", f"{P}/browser-ext/src/sidepanel.ts",
        f"{P}/browser-ext/src/sidepanel_api.ts", f"{P}/browser-ext/src/sidepanel_api.test.ts", f"{P}/browser-ext/static/sidepanel.html",
        f"{S}/learn.mjs", f"{S}/learn.test.mjs", f"{P}/mission/src/ui/**", LEARN],
  accept=LTEST,
  steps=["Why (the owner, 3 Dec): 'Also on the minion side browser extension, when i click watch/learn, why there is 2 approval. "
         "Combine them into one'. " + ROW.format(ids="R106") + " Cause: startWatchLearn (browser-ext sidepanel_api.ts) starts two things "
         "at once, the steps recording (learn/rec/start) and the data-call learning (learn/api/start), and each asks its own approval. "
         "Find code with Trail: trail ask 'watch learn approval', trail callers approvalText, trail callers startWatchLearn.",
         "Fix: one Watch/Learn start = ONE approval card, worded like 'Watch your steps and record this app's data calls on <app>, "
         "<machine>, for up to 10 minutes'. One approve starts both; one deny starts neither and says so. Do it once on the machine "
         "(a combined start, or the second part reusing the first part's decision for the same tab and the same start, never a "
         "blanket skip). Same for Watch/Learn started from the Operation and minion pages on a Kheira browser pane, if that path also "
         "asks twice today (check and say in the learning). Stopping still stops both.",
         "Tests first: one Watch/Learn start on an add-on tab produces exactly one pending approval; approving it starts the steps "
         "recording and the data-call learning; denying starts neither; a later separate Learn API start still asks again. Run the "
         "unit tests in a subagent as your brief says. " + BRIDGE],
  test="startWatchLearn on an add-on tab -> exactly one approval pending; approve -> rec and api both running; deny -> neither",
  out="panel layout (card ui); pairing and opening tabs (card addon); any change on effibit01 or ryzen."),
 dict(key="r107", who="t3-claude", pts=3, after=["addon", "ui"],
  title="R107 (Kheira v1.0.1): on a minion, Edge/Chrome installed apps always open in the real browser with the add-on",
  owns=[f"{P}/mission/src/openapp/**", f"{S}/open-app.mjs", f"{S}/open-app.test.mjs", f"{P}/aux-node/src/minion_pages.ts",
        f"{P}/aux-node/src/minion_pages.test.ts", f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext.test.ts",
        f"{P}/browser-ext/src/open_tab.ts", f"{P}/browser-ext/src/open_tab.test.ts", f"{P}/browser-ext/src/background.ts",
        f"{P}/pane/src/desktop/**", f"{P}/mission/src/ui/**", LEARN],
  accept=ALL,
  steps=["Why (the owner, 3 Dec): 'With the default browser not selected, on the minion side, if i open a app that is an extension of "
         "browser apps, it should open in the browser with extension connect, else it not reachable from the Kheira.' "
         + ROW.format(ids="R107") + " Cause: browserLineUrl (mission/src/openapp/auto.ts and static/open-app.mjs) treats a browser line "
         "as a web app only when it carries an http(s) address; an installed Edge/Chrome app starts as msedge.exe --app-id=<id> "
         "(often with --profile-directory) and no address, so it starts as a plain program window that the add-on cannot see. "
         "Find code with Trail: trail callers browserLineUrl, trail ask 'desktop app open minion'.",
         "Fix: a line that starts a known browser with --app-id=..., --app=URL or an address is a BROWSER APP: on a minion it always "
         "opens in the real browser with the add-on attached, whatever the real-browser box says (plain web addresses keep R103: box "
         "unticked -> Kheira's own browser). For --app-id: start the line as given, then attach the add-on to the new app window's tab "
         "(the add-on can see app windows through the tabs API; find the tab created after the launch), using the add-on start/attach "
         "path from the merged D67 work. If the add-on is not paired or does not connect in time, the app still opens and the answer "
         "says plainly that Kheira cannot reach it until the add-on is set up. The Open app box shows 'Opens in your browser with the "
         "add-on' for such a line.",
         "Tests first: browser line with --app-id -> browser app; minion open with the box unticked -> real-browser path with attach; "
         "add-on missing -> opened, note says not reachable; a plain address with the box unticked -> Kheira's own browser (R103 kept). "
         "Run the unit tests in a subagent as your brief says. " + BRIDGE],
  test="msedge --profile-directory=Default --app-id=abc -> browser app; minion open-app unticked -> real browser + attach; no add-on -> opened with the not-reachable note; plain URL unticked -> trellis_browser",
  out="pairing persistence (card addon); approvals (card R106); any change on effibit01 or ryzen."),
 dict(key="r108", who="t3-claude", pts=5, after=["r106"],
  title="R108 (Kheira v1.0.1): an explore-an-app skill: the agent explores an app for 5-10 min from chat and saves skills",
  owns=[f"{P}/tools/src/app_learn.ts", f"{P}/tools/src/app_learn.test.ts", f"{P}/tools/src/pane.ts", f"{P}/tools/src/pane.test.ts",
        "skills/starter/explore-an-app/**", f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts",
        f"{P}/aux-node/src/wire_learn.test.ts", f"{P}/agent-runtime/src/pane-host.ts", f"{P}/agent-runtime/src/pane-host.test.ts", LEARN],
  accept=f"{F} --filter @trellis/tools --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/agent-runtime --filter @trellis/skills test && echo accept-ok",
  steps=["Why (the owner, 3 Dec): 'Is there a way for the agent to self explore the apps and make it a skill on it own? Like taking a 5-10 "
         "mins running and understanding on the apps without human intervention?' then 'I think it should be a exploring skill rather "
         "than building into the apps. I trigger it from the chat and the agent will use the skills to start it and record it like "
         "watch/learn outputs.' " + ROW.format(ids="R108") + " Find code with Trail: trail skeleton aux/packages/tools/src/app_learn.ts, "
         "trail ask 'watch learn recording steps saved skill', trail ask 'starter skills loader'.",
         "Tool: the agent's app_learn tool today starts only the data-call learning. Add a way for the agent to start a full "
         "Watch/Learn on one of its panes (steps + data calls together, ONE approval card, reusing the combined start that card R106 "
         "merged), and to stop it with save, giving a skill name. The steps recording must record the AGENT's own clicks and typing on "
         "that pane (the pane read/act path), not only the owner's, so the saved result is the same kind of skill and ops files "
         "Watch/Learn makes and shows in the same Learned skills list. Apprentice mode and the approval rules stay as they are.",
         "Safe exploring: while such a session is marked exploring, the agent's pane actions are limited to looking and moving around: "
         "navigate within the app's own site, click links, tabs and menus, open and close dialogs, scroll, type into search boxes. "
         "Refused with a plain reason: submitting forms that save or send, buttons named like save/send/submit/delete/remove/buy/pay/"
         "confirm/publish, typing into password fields, leaving the app's site, downloads. A hard time limit (default 10 minutes, "
         "at most 15) stops and saves the session by itself.",
         "Skill: skills/starter/explore-an-app/SKILL.md (same format as skills/starter/save-a-workflow-as-a-skill). The owner says in "
         "Agent Chat something like 'explore this app for 10 minutes'; the skill tells the agent to: pick the open app pane (pane_list), "
         "start the exploring Watch/Learn (one approval), map the app (main menu, each section, search, filters, detail pages) with "
         "the safe actions only, keep notes of what each screen is for, stop and save one skill per useful path found with a plain name "
         "('Find an order by number', 'Open the monthly report'), then tell the owner in chat what it saved and that each skill can be "
         "kept or deleted in Watch/Learn's Learned skills list. It never asks the owner for passwords; a sign-in page means it stops "
         "and asks the owner to sign in first.",
         "Tests first: the tool starts steps+data together with one approval; agent pane actions during the session are recorded as "
         "steps; the exploring guard refuses a 'Delete' button click, a password field and an off-site link, and allows a menu click "
         "and a search; the time limit stops and saves; the starter skill loads (skills loader test). Run the unit tests in a subagent "
         "as your brief says. " + BRIDGE],
  test="agent starts exploring Watch/Learn -> one approval, steps+calls recorded from its own actions; guard refuses delete/password/off-site, allows menu/search; time limit saves; starter skill explore-an-app loads",
  out="the add-on's pairing and tab opening (card addon); Open app for browser apps (card R107); any change on effibit01 or ryzen; running a live exploration on a real machine."),
 dict(key="d70", who="t3-agy", pts=3, after=[],
  title="D70 (Kheira v1.0.1): a new mission never opens its apps before the owner presses Run",
  owns=[f"{P}/mission/src/plan/**", f"{P}/mission/src/canvasstate/**", f"{P}/mission/src/runner/**", f"{P}/mission/src/web/**",
        f"{P}/mission/src/store/**", f"{S}/operate.mjs", f"{S}/operate.html", f"{S}/mission-setup.mjs", f"{S}/mission-setup.html",
        f"{S}/canvas-slots.mjs", f"{P}/mission/src/ui/**", f"{P}/aux-node/src/missions.ts", f"{P}/aux-node/src/missions.test.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why (the owner, 3 Dec): 'when i create a new mission and the step involed opening a certain apps. When the mission get "
         "created, the apps was opened before i issue run.' " + ROW.format(ids="D70") + " Already ruled out by reading code: the "
         "planning turn has no tools (plan/turn.ts), and machine tasks are created only on mission.start (plan/fanout.ts). Find what "
         "else opens an app between Create and Run with Trail: trail ask 'open app on mission create', trail callers openApp, "
         "trail ask 'canvas restore mission apps', trail ask 'pane_open before start'. Candidates: the Operation page or canvas slots "
         "restoring or pre-opening the mission's apps (mission.apps, step app_origin), the minion canvas state, an agent turn started "
         "on create or on plan ready, the setup page saving with an app.",
         "Write the failing test first: create a mission whose plan has a step with an app, let planning finish, load the Operation "
         "page (fake fleet/API), and assert that no open-app request, pane_open or machine task happened before mission.start. Then fix "
         "the cause so nothing opens until Run; pressing Run still opens the app as today. Say in the learning what the cause was.",
         "If the cause turns out to be in a file outside your owns, stop and write it in your notes with the file and line; do not edit "
         "it. Run the unit tests in a subagent as your brief says. " + BRIDGE],
  test="mission with an app step: create + plan + load Operation page -> zero open-app calls, zero pane_open, zero tasks until mission.start; start -> the app opens",
  out="Open app box behaviour for browser apps (card R107); Watch/Learn (cards R106, R108); any change on effibit01 or ryzen."),
]

def body(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"]]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged first; build on main as it is then).\n\n" if c["after"] else "")
    brief = ('Approved Kheira batch v1.0.1 (Cheng 3 Dec: "Let start the build v1.0.1"). '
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
                            "Blocked: waits for the v1.0.1 card(s) " + ", ".join(f"{k} ({ids.get(k, '?')})" for k in c["after"]) +
                            " to merge first (they edit the same files). Unblock after their merge."], capture_output=True)
        s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
                            "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
                            "--delivery-mode", "notify+wake", tid], capture_output=True).returncode
        print(c["key"], tid, c["who"], "blocked" if c["after"] else "ready", "sub", s)
    if not CREATE:
        print(f"{len(CARDS)} cards; every body parsed (owns, accept, repo) - dry run only, nothing created")


if __name__ == "__main__":
    main()
