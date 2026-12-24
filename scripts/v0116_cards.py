"""v0.11.6 card script: D65 (live check on effibit01, 2 Dec): Open app with "Open in my real browser" unticked still opened a real-browser tab on a paired minion.
Cheng 2 Dec: "fix it now".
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
LEARN, UX = ".trail/learnings/**", "docs/ux/v0116/**"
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
 dict(key="d65", who="t3-claude", pts=2, after=[],
  title="D65 (v0.11.6): Open app with the real-browser box unticked opens in Trellis's own browser even with the add-on paired",
  owns=[f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext.test.ts", f"{P}/mission/src/openapp/**",
        f"{P}/aux-node/src/wire_ui_minion.ts", f"{P}/aux-node/src/wire_ui_minion.test.ts", LEARN],
  accept=MTEST,
  steps=["Why (found live on the owner's Windows minion, 2 Dec, add-on paired): Open app with real_browser false (the owner unticked "
         "'Open in my real browser') for https://example.org answered opened_in 'trellis_browser', but the pane was a real-browser tab "
         "(pane id x-..., source browser_ext in the minion pane list). Before the add-on was paired the same request opened a Trellis "
         "browser pane correctly. Read the row: grep -n -E '^\\\\| (D65|R101) ' CHANGELOG.md, and the R101a learnings in .trail/learnings/.",
         "Cause: aux-node/src/browser_ext.ts panes(base).open applies the R101a auto rule to every pane open with an http(s) address "
         "(service.isPaired() -> openRealTab). The node pane controller handed to createOpenAppMinion (aux-node/src/panes.ts withTabs, "
         "wire_ui_minion.ts) is that wrapped controller, so the minion open_app handler's Trellis-browser path (mission/src/openapp/minion.ts, "
         "real_browser false, panes.open with stamp source owner_open_app) is turned into a real tab. Check with Trail: "
         "trail callers openRealTab, trail ask 'pane open auto real browser'.",
         "Fix: an explicit Trellis-browser open must skip the auto rule. Add a small explicit marker on the open request (for example "
         "p.real_browser === false, or a trellisOnly flag) that panes(base).open honours by going straight to base.open; set it from the "
         "open_app handler when real_browser is false (and from the overlord's own-machine path in mission/src/openapp/service.ts if it "
         "uses the same wrapped controller). The agent's pane_open with no marker keeps the R101a auto rule. opened_in must say what "
         "really happened: if a real tab was opened answer 'real_browser'.",
         "Tests first: browser_ext.test.ts (paired add-on: open with the marker -> base.open, no openRealTab call; without it -> real tab "
         "as today) and a minion open_app test (paired, real_browser false -> Trellis browser pane, opened_in trellis_browser; real_browser "
         "absent -> real tab, opened_in real_browser). Run the unit tests in a subagent as your brief says."],
  test="with a fake paired extension service, panes(base).open({url:'https://example.org', <explicit Trellis-browser marker>}) calls base.open and never openRealTab; the minion open_app handler with real_browser false on a paired node answers a non-extension pane id and opened_in trellis_browser",
  out="the Open app box UI; the add-on's own code; pairing that survives restarts (D64, next batch); desktop panes (R100, on hold); any change on effibit01 or ryzen."),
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
                            "Blocked: waits for the v0.11.6 card(s) " + ", ".join(f"{k} ({ids.get(k, '?')})" for k in c["after"]) +
                            " to merge first (they edit the same files). Unblock after their merge."], capture_output=True)
        s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
                            "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
                            "--delivery-mode", "notify+wake", tid], capture_output=True).returncode
        print(c["key"], tid, c["who"], "blocked" if c["after"] else "ready", "sub", s)
    if not CREATE:
        print(f"{len(CARDS)} cards; every body parsed (owns, accept, repo) - dry run only, nothing created")


if __name__ == "__main__":
    main()
