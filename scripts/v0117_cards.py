"""v0.11.7 card script: D66 page stuck on "Connecting..." (6 HTTP/1.1 connections used by never-ending streams) and
R103 real browser not the default. Cheng 2 Dec: "this is top priority", "Yes do that now".
Part 1 header kept below: R100 desktop apps on the canvas as a live picture the agent sees; D59 minion Watch/Learn on an add-on tab;
D60 minion Watch/Learn + Open app buttons behave/highlight like the overlord. Cheng 2 Dec: "Yes, build D59 and R100 as v0.11.5 now",
then "add on to it ... highlight when selected".

Usage: python3 scripts/v0115b_cards.py            (dry run)
       python3 scripts/v0115b_cards.py --create   (creates the cards, subscribes topic 27249)
"""
import importlib.util, json, os, subprocess, sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CREATE = "--create" in sys.argv
spec = importlib.util.spec_from_file_location("v0111", os.path.join(REPO, "scripts/v0111_cards.py"))
sys.argv = ["x"]; m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
S = "aux/packages/mission/static"
LEARN, UX = ".trail/learnings/**", "docs/ux/v0117/**"
COMMON = m.COMMON.replace("docs/v0111-plan.md and ", "").replace("The evidence per item is in the owner's", "The owner's")
TEST = "cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match --filter @trellis/mission test && echo accept-ok"
SHOTS = ("Check it in a real headless browser (chrome-headless-shell) on BOTH static pages (operate.html and minion-operate.html, "
         "served from the package's static folder with fake data where needed) and commit 1440x900 and 390x844 screenshots under docs/ux/v0115/.")

P = "aux/packages"
MTEST = ("cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match --filter @trellis/mission "
         "--filter @trellis/aux-node test && echo accept-ok")
STEST = ("cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match --filter @trellis/pane "
         "--filter @trellis/tools --filter @trellis/agent-runtime --filter @trellis/aux-node test && echo accept-ok")
NOWIN = ("There is no Windows machine for you: test the PowerShell part with the existing FakeUia/fake helper pattern, keep the script "
         "parse-clean (the existing helper tests show how), and say in the Trail learning that it was not run on real Windows.")

CARDS = [
 dict(key="d66", who="t3-claude", pts=5, after=[],
  title="D66 (v0.11.7): the Operation page never uses up the browser's 6 connections; a closed pane's stream ends at once",
  owns=[f"{S}/**", "aux/packages/canvas/static/**", "aux/packages/canvas/src/server/**", "docs/ux/v0117/**", LEARN],
  accept=("cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match --filter @trellis/mission "
          "--filter @trellis/canvas test && echo accept-ok"),
  steps=["Why (the owner, 2 Dec, top priority): after creating a new mission the Operation page shows 'Connecting... Trellis is slow to "
         "answer' for minutes and nothing works. Reproduced on the real overlord in headless Chromium: the site is served over HTTP/1.1 "
         "(the tailnet https front), a browser allows 6 connections per host, and the page held 6 never-ending requests: "
         "/mission/api/stream opened FOUR times by operate.html itself (EventSource, at 1.6-1.9 s) plus two canvas iframes "
         "(/canvas/?pane=<node>%00<pane>&embed=1) each holding fetch /canvas/<node>/<pane>/stream for real-browser tabs (x-...) that had "
         "already been closed. Every other call (approvals, kanban, mode, machines, context, terminal, assist) then queued forever "
         "(48 pending after 25 s) though the server answers them in 0.02 s. Read the row: grep -n '^| D66 ' CHANGELOG.md. "
         "shared-es.mjs (makeSharedEventSource) was meant to give one stream per URL but four components still open their own: find "
         "them with Trail: trail ask 'EventSource mission api stream', trail callers makeSharedEventSource (audit-tab, chat, counts, "
         "kanban, mode, tabs-live, terminal, learn, assist-panel, live-feed...).",
         "Fix 1: exactly ONE /mission/api/stream per page: every component on operate.html and minion-operate.html gets the shared "
         "EventSource (make it the default inside each module, e.g. a page-wide singleton in shared-es.mjs, not only when a caller passes "
         "it). Test that mounting the whole Operation page with a fake EventSource opens the stream URL once.",
         "Fix 2: a canvas pane stream for a pane that does not exist any more (closed tab, unknown pane id) must answer at once (404 or an "
         "end event) instead of hanging, and the canvas iframe must then stop retrying and show 'This app was closed' (canvas server "
         "stream.ts + canvas static app.mjs). The Operation page must not keep a canvas slot pointing at a closed pane.",
         "Fix 3 (budget guard): count long-lived connections per page: page stream 1 + at most one per visible canvas pane; with the "
         "default layout (Main Canvas + Canvas 2) that is at most 3, leaving 3 for normal calls. If a canvas pane stream could use a short "
         "poll instead of a held fetch without losing the live picture, prefer that; say what you chose in the learning.",
         "Tests first, then a real check: serve the static pages with a fake API in headless Chromium (chrome-headless-shell), create the "
         "Operation page for a new mission with two canvas slots pointing at closed panes, and show that no request is still pending "
         "after 10 s except the one page stream (print the pending list), and no 'Connecting...' note. Commit a 1440x900 screenshot "
         "under docs/ux/v0117/. Run the unit tests in a subagent as your brief says."],
  test="mount operate.html with a counting fake EventSource -> /mission/api/stream opened once; canvas stream for an unknown pane id answers within 1 s; with two closed panes in canvas slots, no fetch stays pending after 10 s besides the page stream",
  out="the browser add-on code; HTTP/2 on the tailnet front (owner machines, not in the repo); the Open app box (card R103); any change on effibit01 or ryzen."),
 dict(key="r103", who="t3-agy", pts=2, after=[],
  title="R103 (v0.11.7): Open app starts with the real-browser box unticked; web apps use Trellis's own browser unless ticked",
  owns=[f"{S}/open-app.mjs", f"{S}/open-app.test.mjs", f"{P}/mission/src/openapp/**", f"{P}/aux-node/src/browser_ext.ts",
        f"{P}/aux-node/src/browser_ext.test.ts", f"{P}/aux-node/src/minion_pages.ts", f"{P}/aux-node/src/minion_pages.test.ts", LEARN],
  accept=MTEST,
  steps=["Why (the owner, 2 Dec): 'why is the default open a real browser always selected for web apps?' / 'It should not be default "
         "for web apps.' This reverses the default from R101 (rows R101, R103 in CHANGELOG.md: grep -n -E '^\\\\| (R101|R103) ' CHANGELOG.md). "
         "Find code with Trail: trail ask 'open app real browser checkbox default', trail callers browserMode.",
         "Open app box (open-app.mjs, overlord and minion pages): 'Open in my real browser' starts UNticked for every address, including "
         "Edge/Chrome app lines; the owner ticks it to use the real browser. The request then always sends real_browser true or false "
         "(never absent) from the box.",
         "Server default (mission/src/openapp auto.ts browserMode, service.ts, minion.ts, aux-node minion_pages.ts): a request with "
         "real_browser absent now means Trellis's own browser (no note), not auto. The agent's own pane_open (aux-node browser_ext.ts "
         "panes(base).open, the R101a auto rule) also opens web addresses in Trellis's own browser by default; the real browser only when "
         "the request asks for it. Keep the trellisOnly marker from D65 working.",
         "Tests first: open-app.test.mjs (box unticked by default, also for an msedge --app= line; ticked sends real_browser true), "
         "service/minion tests (absent -> Trellis browser, true -> real tab), browser_ext.test.ts (agent pane_open with a paired add-on "
         "-> base.open, no openRealTab). Run the unit tests in a subagent as your brief says."],
  test="open-app box unticked by default; real_browser absent -> trellis_browser with no note; agent pane_open with paired add-on -> base.open",
  out="the live-stream connection budget (card D66); pairing that survives restarts (D64); the add-on's own code; any change on effibit01 or ryzen."),
]

def body(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"]]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged first; build on main as it is then).\n\n" if c["after"] else "")
    brief = ('Approved Trellis beta batch v0.11.5 (Cheng 2 Dec: "build that into v0.11.5" for R101 and D62). '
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
    for c in CARDS:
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
                            "Blocked: waits for the v0.11.7 card(s) " + ", ".join(f"{k} ({ids.get(k, '?')})" for k in c["after"]) +
                            " to merge first (they edit the same files). Unblock after their merge."], capture_output=True)
        s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
                            "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
                            "--delivery-mode", "notify+wake", tid], capture_output=True).returncode
        print(c["key"], tid, c["who"], "blocked" if c["after"] else "ready", "sub", s)
    if not CREATE:
        print(f"{len(CARDS)} cards; every body parsed (owns, accept, repo) - dry run only, nothing created")


if __name__ == "__main__":
    main()
