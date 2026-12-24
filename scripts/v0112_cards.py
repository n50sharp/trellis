"""v0.11.2 card script (Cheng 1 Dec: "install onto the 3 machines and in parallel start the building the v0.11.2").

Items: R83 (minion task list + terminal clean-up), R84 (one Watch/Learn button), D52 (v0.11.1 follow-ups a-d).
Usage: python3 scripts/v0112_cards.py            (dry run: checks every body parses)
       python3 scripts/v0112_cards.py --create   (creates the cards, blocked ones get a 'waits for' comment, subscribes topic 27249)
"""
import importlib.util, json, os, subprocess, sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CREATE = "--create" in sys.argv
spec = importlib.util.spec_from_file_location("v0111", os.path.join(REPO, "scripts/v0111_cards.py"))
sys.argv = ["x"]; m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
P = "aux/packages"
COMMON = m.COMMON.replace("docs/v0111-plan.md and ", "").replace("The evidence per item is in the owner's", "The owner's")
MISSION_TEST = "cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match {f} test && echo accept-ok"
MINION_NOTE = ("The minion page only gets the static files named in aux-node/src/minion_pages.ts PAGES and mission/src/minionui/ui.ts. "
               "learn.mjs, assist-panel.mjs, terminal.mjs and minion-operate.mjs are loaded there: any NEW static import from them must be added to "
               "those lists (live-feed.mjs is NOT served there; do not import it from these files). Check: "
               "python3 ~/.hermes/scripts/trellis/minion_imports_check.py . must print 'imported but not served: []'.")
SHOTS = "Check it in a real headless browser (chrome-headless-shell) and commit 1440x900 and 390x844 screenshots under docs/ux/v0112/."

CARDS = [
 dict(key="clean", who="t3-claude", after=[],
  title="R83 (v0.11.2): clear finished tasks from the minion task list and clear the terminal list, so neither grows without end",
  owns=[f"{P}/mission/src/minionui/ui.ts", f"{P}/mission/src/minionui/r83.test.ts", f"{P}/mission/static/minion-operate.mjs",
        f"{P}/mission/static/minion-operate.html", f"{P}/mission/static/minion-operate.css", f"{P}/mission/static/minion-operate.test.mjs",
        f"{P}/mission/static/terminal.mjs", f"{P}/mission/static/terminal.css", f"{P}/mission/static/terminal.test.mjs",
        f"{P}/mission/src/terminal/toolfeed.ts", f"{P}/mission/src/terminal/api.ts", f"{P}/mission/src/terminal/r83.test.ts",
        f"{P}/mission/src/ui/r83.static.test.ts", f"{P}/aux-node/src/minion_tasks_r83.test.ts", f"{P}/aux-node/src/minion_pages.ts",
        "docs/ux/v0112/**", ".trail/learnings/**"],
  accept=MISSION_TEST.format(f="--filter @trellis/mission --filter @trellis/aux-node"),
  steps=["Owner's words (CHANGELOG R83): 'need a way to clean-up the minion assigned tasks, terminal screen else it will grow beyond manageable'.",
         "Minion task list (minion page, GET /mission/api/minion/tasks in mission/src/minionui/ui.ts, painted by paintTasks in static/minion-operate.mjs): "
         "add a 'Clear finished' button beside the task count. It calls a new POST /mission/api/minion/tasks/clear that hides every task in a finished "
         "state (done, failed, cancelled/stopped) assigned before now; running and waiting tasks are never hidden. Keep the hidden set as a "
         "'cleared before' time per node in the node's own state (no ledger rewrite; ledger and audit rows stay), write one audit row "
         "'minion_tasks_cleared {count}'. Also cap the list: at most 20 finished tasks shown, newest first, with 'Show older (N)'.",
         "Terminal (static/terminal.mjs on both pages; feed in src/terminal/toolfeed.ts): add a 'Clear' button in the terminal header that clears the "
         "list on screen and remembers the newest call id as the clear point (per page, localStorage), so only calls after it come back after a reload "
         "(the server list already accepts ?after=). Keep the row cap at 200 and say '<N> older calls hidden' at the top when rows were dropped. "
         "Nothing is deleted from the ledger.",
         MINION_NOTE, SHOTS],
  test="a node with 30 finished + 2 running tasks: after clear the list holds only the 2 running; a task finished after the clear still shows; "
       "the clear writes one audit row; terminal Clear leaves 0 rows and a reload asks with ?after=<clear point>; more than 200 calls shows the hidden-count line.",
  out="deleting ledger rows; the overlord kanban board; R84."),
 dict(key="sendall", who="t3-claude", after=["clean"],
  title="D52d (v0.11.2): the last minion page files (operate.html, terminal, context meter) use the cached, compressed file sender",
  owns=[f"{P}/mission/src/minionui/ui.ts", f"{P}/mission/src/minionui/d52d.test.ts", f"{P}/mission/src/web/static_send.ts", ".trail/learnings/**"],
  accept=MISSION_TEST.format(f="--filter @trellis/mission --filter @trellis/aux-node"),
  steps=["CHANGELOG D52 (d): R82-C4 left operate.html, terminal.mjs/css, minion-terminal.mjs and context-meter.mjs served by mission/src/minionui/ui.ts "
         "with no-store and no ETag (~38 KB per minion page load). Serve them through sendStaticFile (mission/src/web/static_send.ts) like the other page "
         "files: ETag + 304, gzip for text, Cache-Control: no-cache. Keep the same names and paths."],
  test="each of the five files answers 304 on a matching If-None-Match and gzip with Accept-Encoding; a changed file gets a new ETag.",
  out="anything else in ui.ts."),
 dict(key="decider", who="t3-claude", after=[],
  title="D52a (v0.11.2): approvals decided from Agent Chat record the owner's login, not 'you'",
  owns=[f"{P}/mission/src/assist/api.ts", f"{P}/mission/src/assist/approvals.ts", f"{P}/mission/src/assist/d52a.test.ts", ".trail/learnings/**"],
  accept=MISSION_TEST.format(f="--filter @trellis/mission"),
  steps=["CHANGELOG D52 (a): assist/api.ts does not pass the owner login to handleChatApprovalHttp, so decided_by is empty on that route and the chat "
         "message says 'you'. Pass the signed-in login (the same login the other approval routes use) so decided_by is the login and the message says "
         "'Approved by <login> at HH:MM'."],
  test="POST /mission/api/assist/approval with a signed-in login records decided_by = that login and the message text names it.",
  out="UI files."),
 dict(key="wlpage", who="t3-agy", after=[],
  title="R84 (v0.11.2): one 'Watch/Learn' button on the Trellis pages replaces Watch me + Learn API; one review card shows steps and data calls",
  owns=[f"{P}/mission/static/learn.mjs", f"{P}/mission/static/learn.css", f"{P}/mission/static/learn.test.mjs",
        f"{P}/mission/src/ui/r84.static.test.ts", "docs/ux/v0112/**", ".trail/learnings/**"],
  accept=MISSION_TEST.format(f="--filter @trellis/mission"),
  steps=["Owner's words (CHANGELOG R84): 'we don't need 2 buttons but just one ... call the button Watch/Learn'. The panel (static/learn.mjs, mountLearn) "
         "is shared by the overlord Operation page and the minion page. Replace the 'Watch me' and 'Learn API' buttons with ONE 'Watch/Learn' button: "
         "pressing it starts both captures on the same pane (POST /mission/api/learn/start for the steps AND POST /mission/api/learn/api/start for the "
         "data calls); 'Stop' stops both. If one of the two cannot start (e.g. no data-call capture for that app), keep the other running and say so in "
         "one plain line.",
         "After Stop show ONE review card with two parts: 'Steps' (the recorded skill, keep/rename as today) and 'Data calls' (the learned ops, "
         "Keep/Drop/Rename as today), and one Save that saves what is kept. Same Apprentice-only rule, 10-min cap, masking and audit rows as today. "
         "Each machine still learns only its own apps (unchanged).",
         MINION_NOTE, SHOTS],
  test="one button only (no 'Watch me' / 'Learn API' labels left); a click posts both start calls with the same pane_id; Stop posts both stops; "
       "a failed data-call start keeps the step recording and shows a plain note; the review card lists steps and data calls with one Save.",
  out="the browser extension (card wlext); server routes."),
 dict(key="wlext", who="t3-agy", after=[],
  title="R84 (v0.11.2): one 'Watch/Learn' button in the browser extension side panel",
  owns=[f"{P}/browser-ext/static/sidepanel.html", f"{P}/browser-ext/static/sidepanel.css", f"{P}/browser-ext/src/sidepanel.ts",
        f"{P}/browser-ext/src/sidepanel_api.ts", f"{P}/browser-ext/test/learn_ext.test.ts", f"{P}/browser-ext/test/r84.test.ts",
        "docs/ux/v0112/**", ".trail/learnings/**"],
  accept=MISSION_TEST.format(f="--filter @trellis/browser-ext"),
  steps=["Owner's words (CHANGELOG R84): one button called 'Watch/Learn' in the extension too. The side panel 'Learn on this tab' section "
         "(static/sidepanel.html #learn-section; src/sidepanel.ts) has a Watch me row and a 'Capture data calls (JSON)' Learn API row. Replace them "
         "with one skill-name input and ONE 'Watch/Learn' button that starts both (the existing watch and learn-API calls in sidepanel_api.ts) and one "
         "Stop; one timer; same 10-min cap and Apprentice approval card. If one of the two cannot start, keep the other and say so.",
         SHOTS + " (render sidepanel.html at 420x900)"],
  test="one button; a click starts both captures for the attached tab; Stop stops both; the cap timer stops both.",
  out="the Trellis pages (card wlpage)."),
 dict(key="layout", who="t3-agy", after=[],
  title="D52b+c (v0.11.2): Operation page top bar never overlaps; the stale-pane row moves under the canvas header",
  owns=[f"{P}/mission/static/operate.css", f"{P}/mission/static/operate.html", f"{P}/mission/static/operate.mjs",
        f"{P}/mission/static/operate.test.mjs", f"{P}/mission/src/ui/d52.static.test.ts", "docs/ux/v0112/**", ".trail/learnings/**"],
  accept=MISSION_TEST.format(f="--filter @trellis/mission"),
  steps=["CHANGELOG D52 (b): at 390x844 the top bar prints the 'More' label over 'Plan & approvals', and at 1440x900 the 'judging' state pill "
         "overlaps the 'Mission' label. Fix both so nothing in the top bar overlaps at 1440x900 and 390x844 with the goal-check pill present "
         "(on a narrow screen move the lower-priority buttons into the More menu rather than shrinking text).",
         "CHANGELOG D52 (c): the D49 stale-pane row (label + Close, renderStalePanes in operate.mjs) sits inside the canvas header, so the header wraps "
         "and clips its title ('Main Ca...') and the Open app / Close app labels. Put it in a thin strip directly under the canvas header instead.",
         SHOTS + " Use a judging mission with the goal check, and a stale pane, in the screenshots."],
  test="a static test that the stale-pane strip is not inside the canvas header element; at both sizes no two top-bar controls' boxes intersect "
       "(measure with getBoundingClientRect in the headless check, record the numbers in the result).",
  out="learn.mjs (card wlpage); terminal."),
]


def body(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"]]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged first; build on main as it is then).\n\n" if c["after"] else "")
    brief = ('Approved Trellis beta batch v0.11.2 (Cheng 1 Dec: "install onto the 3 machines and in parallel start the building the v0.11.2"). '
             "Find code with Trail first (trail ask / callers / skeleton). Tests first. Add a Trail learning. No deploy.")
    return ("\n".join(head) + "\n\n" + brief + "\n\n" + c["title"] + "\n\n" + after + COMMON + "\n\nSteps, in order:\n" + steps +
            "\n\nTest to write first: " + c["test"] + "\n\nOut of scope: " + c["out"] + "\n\n" + m.TAIL + "\n")


def main():
    rc = m.run_card_mod()
    lanes = [c["who"] for c in CARDS]
    assert lanes.count("t3-agy") >= 2 and lanes.count("t3-claude") >= 2, lanes
    ids = {}
    for c in CARDS:
        b = body(c); o, a = rc.parse_card_fields(b)
        assert o and a.endswith("accept-ok"), c["key"]
        if not CREATE:
            print(c["key"], c["who"], len(o), "owns; after", c["after"]); continue
        cmd = ["hermes", "kanban", "--board", "trellis-harness", "create", c["title"][:118], "--assignee", c["who"],
               "--workspace", "dir:" + REPO, "--body", b, "--json"]
        if c["after"]:
            cmd[-1:-1] = ["--initial-status", "blocked"]
        p = subprocess.run(cmd, capture_output=True, text=True)
        tid = json.loads(p.stdout[p.stdout.index("{"):])["id"]; ids[c["key"]] = tid
        if c["after"]:
            subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "comment", tid,
                            "Blocked: waits for the v0.11.2 card(s) " + ", ".join(f"{k} ({ids.get(k, '?')})" for k in c["after"]) +
                            " to merge first (they edit the same files). Unblock after their merge."], capture_output=True)
        s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram", "--chat-id=" + os.environ["KHEIRA_TG_CHAT"],
                            "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group", "--delivery-mode", "notify+wake", tid],
                           capture_output=True).returncode
        print(c["key"], tid, c["who"], "blocked" if c["after"] else "ready", "sub", s)


if __name__ == "__main__":
    main()
