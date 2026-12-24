"""v0.11.5 card script part 2: R101 web apps go the browser add-on way automatically; D62 no screen-copy fallback.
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
LEARN, UX = ".trail/learnings/**", "docs/ux/v0115/**"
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
 dict(key="auto", who="t3-claude", pts=5, after=[],
  title="R101a D62 (v0.11.5): Open app sends anything a browser can open to the real browser via the add-on automatically",
  owns=[f"{P}/mission/src/openapp/**", f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext.test.ts",
        f"{P}/mission/src/browserext/service.ts", f"{P}/mission/src/browserext/browserext.test.ts",
        f"{P}/tools/src/app_op.ts", f"{P}/tools/src/app_op.test.ts",
        f"{P}/pane/src/desktop/helper/uia-helper.ps1", f"{P}/pane/src/desktop/helper.ts", f"{P}/pane/src/desktop/helper.test.ts", LEARN],
  accept=STEST.replace("--filter @trellis/pane ", "--filter @trellis/pane --filter @trellis/mission "),
  steps=["Why (the owner, 2 Dec): 'Better to swing to browser extension way instead automatically' and 'If the apps can be open in a "
         "browser, automatically swing it there'. Read the rows: grep -n -E '^\\| (R101|D62|R99) ' CHANGELOG.md. Today Open app opens a web "
         "address in Trellis's own hidden browser unless real_browser is true (R99: mission/src/openapp/service.ts open(), minion.ts "
         "open_app handler, aux-node browser_ext.ts openTab). Find code with Trail: trail ask 'open app real browser openTab', "
         "trail ask 'desktop app command line launch'. Read the R99 and R98 learnings in .trail/learnings/.",
         "Auto choice: real_browser becomes three-way: true (real browser), false (Trellis's own browser, the owner unticked it), absent = auto. "
         "Auto means: if this machine's browser add-on has been paired (the browser extension service's own stored pairing; find how it "
         "knows), open in the real browser exactly like real_browser true; if it was never paired, open in Trellis's own browser at once and "
         "add note 'The Trellis browser add-on is not set up on <machine>, so this opened in Trellis's own browser.' If it is paired but the "
         "add-on does not connect within the existing wait, fall back the same way with note '...did not answer on <machine>...'. "
         "Same on the overlord's own machine and on a minion (the minion answers the note in its open_app reply). The answer carries "
         "opened_in: 'real_browser' | 'trellis_browser' and the note, and the pane_opened event records which.",
         "Browser command lines: R98 lets Open app take a full program line (e.g. msedge.exe --profile-directory=Default --app=http://127.0.0.1:42003/). "
         "When the line starts a known browser (msedge, chrome, brave, firefox by file name, any path) and carries one http(s) address "
         "(--app=URL or a bare URL argument), treat it as that web address under the auto rule above instead of starting the program. "
         "Lines without an address, or other programs, start as today. Local files (.html) stay as today; say so in the learning.",
         "Agent side: the agent's open-app tool (find it; app_op.ts or the mission tools) gets the same auto rule with no new argument.",
         "D62 (privacy, found live on ryzen 2 Dec): in uia-helper.ps1 the window picture op falls back to CopyFromScreen when PrintWindow "
         "fails; that copies whatever is on top at that spot, i.e. other windows of the owner. Remove the screen-copy fallback: when "
         "PrintWindow fails, answer an error 'this window cannot be pictured'. Keep everything else of the picture op. " + NOWIN,
         "Tests first: service.test.ts and minion.test.ts (auto with paired add-on -> real browser; never paired -> Trellis browser + note; "
         "paired but no answer -> fallback + note; real_browser false -> Trellis browser; an Edge --app=URL line -> real browser with that "
         "URL; notepad -> desktop as today), helper test that the picture op has no screen-copy path."],
  test="open({url:'https://example.com'}) with a fake paired extension service calls openTab; with no pairing it uses the hidden-browser path and returns note + opened_in trellis_browser; open({desktop_app:'msedge.exe --app=http://127.0.0.1:42003/'}) opens that URL the add-on way.",
  out="the Open app box itself (card R101b); the browser add-on's own code; desktop panes on the canvas (R100, on hold); any change on effibit01 or ryzen."),
 dict(key="ui", who="t3-agy", pts=3, after=["auto"],
  title="R101b (v0.11.5): Open app box uses the real browser by default and says plainly where the app opened, both pages",
  owns=[f"{S}/open-app.mjs", f"{S}/open-app.test.mjs", f"{S}/operate.mjs", f"{S}/operate.test.mjs", f"{S}/operate.css",
        f"{S}/minion-operate.mjs", f"{S}/minion-operate.test.mjs", f"{S}/minion-operate.css", UX, LEARN],
  accept=MTEST,
  steps=["Why: R101 (grep -n '^| R101 ' CHANGELOG.md). Card R101a (merged before this one starts) made the node choose the real browser "
         "automatically when the add-on is set up, fall back to Trellis's own browser with a plain note, and treat a browser app shortcut "
         "line (msedge --app=URL) as a web address. Find code with Trail: trail ask 'open app real browser tick box'.",
         "In open-app.mjs (shared by both pages): the 'Open in my real browser' tick box is ticked by default whenever the entry is a web "
         "address OR a browser command line with an address; send nothing (auto) while it is ticked, and real_browser false only when the "
         "owner unticks it. After opening show where it opened, from the answer: 'Opened in your browser' or the node's note as is. "
         "A browser shortcut line pasted in the box shows the tick box too (reuse the R101a detection rule client-side, small and tested). "
         "Opening in the real browser selects the new pane on the canvas like any web open.",
         "Tests first: open-app.test.mjs (default ticked for an address and for an Edge --app line, payload without real_browser when ticked, "
         "false when unticked, note shown). " + SHOTS + " Include the box with an Edge shortcut line and the fallback note."],
  test="open-app.test.mjs: typing https://example.com shows the tick box ticked; Open sends no real_browser; unticking sends real_browser false; an answer with note shows the note.",
  out="the node logic (R101a); the browser add-on; desktop panes on the canvas (R100, on hold)."),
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
    assert {c["who"] for c in CARDS} == {"t3-claude", "t3-agy"}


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
                            "Blocked: waits for the v0.11.5 card(s) " + ", ".join(f"{k} ({ids.get(k, '?')})" for k in c["after"]) +
                            " to merge first (they edit the same files). Unblock after their merge."], capture_output=True)
        s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
                            "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
                            "--delivery-mode", "notify+wake", tid], capture_output=True).returncode
        print(c["key"], tid, c["who"], "blocked" if c["after"] else "ready", "sub", s)
    if not CREATE:
        print(f"{len(CARDS)} cards; every body parsed (owns, accept, repo) - dry run only, nothing created")


if __name__ == "__main__":
    main()
