"""v0.11.4 card script: D58 (overlord Open app box hidden/cut off), R96 (minion Close app), R97 (minion Watch/Learn always),
R98 (Open app takes a full program path with arguments). Cheng 1 Dec: "rebuild with all the changes now".

Usage: python3 scripts/v0114_cards.py            (dry run)
       python3 scripts/v0114_cards.py --create   (creates the cards, blocked ones get a 'waits for' comment, subscribes topic 27249)
"""
import importlib.util, json, os, subprocess, sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CREATE = "--create" in sys.argv
spec = importlib.util.spec_from_file_location("v0111", os.path.join(REPO, "scripts/v0111_cards.py"))
sys.argv = ["x"]; m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
S = "aux/packages/mission/static"
LEARN, UX = ".trail/learnings/**", "docs/ux/v0114/**"
COMMON = m.COMMON.replace("docs/v0111-plan.md and ", "").replace("The evidence per item is in the owner's", "The owner's")
TEST = "cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match --filter @trellis/mission test && echo accept-ok"
SHOTS = ("Check it in a real headless browser (chrome-headless-shell) on BOTH static pages (operate.html and minion-operate.html, "
         "served from the package's static folder with fake data where needed) and commit 1440x900 and 390x844 screenshots under docs/ux/v0114/.")

PTEST = "cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match --filter @trellis/pane test && echo accept-ok"
D = "aux/packages/pane/src/desktop"

CARDS = [
 dict(key="d58", who="t3-claude", pts=2, after=[],
  title="D58 (v0.11.4): the Open app box is never hidden behind or cut off by another panel, overlord and minion pages",
  owns=[f"{S}/operate.css", f"{S}/minion-operate.css", f"{S}/v0114_d58.test.mjs", "aux/packages/mission/src/ui/v0114_d58.static.test.ts", UX, LEARN],
  accept=TEST,
  steps=["Read the owner's row first: grep -n '^| D58 ' CHANGELOG.md. The owner says this is the same mistake as R14 (the Menu was hidden behind the chat) and the D-fix recorded in the Trail learning 'Operation header menu stacking above canvas grid' (read it: trail ask 'menu stacking above canvas').",
         "Measured live on the overlord page (headless Chrome): the Open app box (.open-app-form, position absolute, z-index 20, top calc(100% + 4px) under the canvas header) sits inside section.canvas-panel, which has position relative, z-index 1 and overflow hidden. At 1366x768 and 1280x650 the bottom of the box is cut off (elementFromPoint at its lower corner hits nothing or the next panel's card-size button). The box for the second canvas is cut off the same way. Two causes: overflow hidden on .canvas-panel clips it, and each panel is its own z-index 1 stacking context so a later panel paints over it.",
         "Fix in CSS so the whole box is visible and on top of every other panel, the chat and the canvas picture, at any window size from 1280x650 up, for every canvas on the overlord page and the minion page: for example while the box is open lift its panel (.canvas-panel:has(.open-app-form:not([hidden])) with a higher z-index than its sibling panels and overflow visible), and give the box a max-height of the space left in the window with its own scroll. Keep the Menu (z 50), the ops drawer (z 40) and dialogs (z 60) above it as today. Do not change what the canvas picture does (D56).",
         "Write v0114_d58.test.mjs (reads both CSS files, asserts the rules) plus the two-line bridge aux/packages/mission/src/ui/v0114_d58.static.test.ts that imports it (the package test only runs src/**/*.test.ts). Check it in a real headless browser on both static pages at 1280x650, 1366x768 and 1440x900 with the box open on each canvas: elementFromPoint at all four inner corners of the box must hit the box. Commit screenshots under docs/ux/v0114/."],
  test="v0114_d58.test.mjs: the lifted-panel rule and the box max-height rule exist in operate.css and minion-operate.css; the Menu, drawer and dialog z-index values stay above the lifted panel.",
  out="any JavaScript change; Close app and Watch/Learn on the minion page (card minion); what Open app accepts (card cmdline)."),
 dict(key="minion", who="t3-agy", pts=3, after=["d58"],
  title="R96 R97 (v0.11.4): minion page Close app and Watch/Learn always beside Open app, in the overlord's layout",
  owns=[f"{S}/minion-operate.html", f"{S}/minion-operate.mjs", f"{S}/minion-operate.test.mjs", f"{S}/minion-operate.css", f"{S}/learn.mjs", f"{S}/learn.test.mjs", "aux/packages/mission/src/minionui/**", UX, LEARN],
  accept=TEST,
  steps=["Read the owner's rows first: grep -n '^| R96 \\|^| R97 ' CHANGELOG.md. The owner: 'there should be a close apps button in trellis minions beside the open app', 'also there should be a watch/lean button as well in the minion trellis', 'follow the same layout as the overlord'.",
         "Layout: the overlord's Main Canvas header (operate.html) is: pane picker, Watch/Learn (learn-slot), Open app (open-app-slot, which also holds the Close app button), size buttons. The minion page (minion-operate.html) today has: picker, name input, Open app, Watch/Learn (hidden), size buttons. Reorder the minion header to the overlord's order (picker, Watch/Learn, Open app + Close app, size buttons); the minion's optional name input stays, placed just before Open app.",
         "R96 Close app: open-app.mjs already has a 'Close app' button (.open-app-close) shown only when the page calls setClosable(true). minion-operate.mjs calls setClosable(Boolean(selected) && owned(selected)), so an app the mission or the overlord opened on this machine shows no Close app. Show Close app whenever an app is chosen in the picker on this machine (any pane of this machine, not only ones the owner opened here); clicking it closes that app through the existing POST /mission/api/minion/close-app (closeSelected). Remove the owned() limit for closing (prototype: the owner may close anything on his own machine); keep the existing error message when the close fails. Do not edit open-app.mjs.",
         "R97 Watch/Learn: learn.mjs shows the control only in Apprentice mode (mode 'advisor'); on the minion page the mode comes from GET /mission/api/minion/mode, which is empty when no mission runs on this machine, so the owner never sees it. On the minion page show Watch/Learn always (add an option to mountLearn, e.g. alwaysShow, used only by minion-operate.mjs; the overlord page keeps today's behaviour), and let it start and stop a watch session in any mode. Only an app opened on THIS machine can be watched, as today; with nothing to watch the button stays visible and says why when clicked.",
         "Tests first in minion-operate.test.mjs and learn.test.mjs. " + SHOTS + " Include the minion header with nothing chosen, with an app chosen that the mission opened (Close app visible), and Watch/Learn on."],
  test="minion-operate.test.mjs: header order picker, learn slot, open-app slot, size; Close app visible for a chosen pane not opened by the owner and it posts close-app with that pane id. learn.test.mjs: with alwaysShow the slot is visible in every mode and without it only in advisor mode.",
  out="the overlord page's behaviour; open-app.mjs; the Open app box stacking (card d58); what Open app accepts (card cmdline)."),
 dict(key="cmdline", who="t3-claude", pts=3, after=[],
  title="R98 (v0.11.4): Open app takes a full program path with arguments (e.g. an Edge app shortcut), starts it on screen",
  owns=[f"{D}/launch.ts", f"{D}/launch.test.ts", f"{D}/helper/uia-helper.ps1", f"{D}/helper.ts", f"{D}/helper.test.ts", f"{D}/driver.ts", f"{D}/driver.test.ts", LEARN],
  accept=PTEST,
  steps=["Read the owner's row first: grep -n '^| R98 ' CHANGELOG.md. The owner typed this into Open app on a Windows minion and it was refused, while the agent could start it: \"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge_proxy.exe\"  --profile-directory=Default --app-id=cagcpofgmfbfdehfkafpopabcdiepcok --app-url=http://127.0.0.1:42003/ --app-launch-source=4",
         "Today launch.ts (R81) accepts a plain name only (PLAIN_NAME: no path, no quotes, no arguments; MAX_APP_NAME 300) and uia-helper.ps1 'launch' never takes an argument list. Trellis is a prototype and the owner asked for open-by-default (no extra rules), so add a second accepted form: a command line = an absolute path to an existing .exe (quoted when it has spaces, or unquoted without spaces) followed by optional arguments. Parse it in launch.ts into { exe, args[] } with Windows command-line quoting rules (double quotes group, the rest split on spaces), keep plain names working exactly as now, keep the 300 character limit on the whole line. Shells and system tools stay refused by file name (the existing refused list: cmd, powershell, pwsh, wscript, cscript, mshta, regedit and the rest already there).",
         "uia-helper.ps1 launch: accept an optional argument list and start the exe with it in the owner's session (Start-Process -FilePath exe -ArgumentList args, never -Verb RunAs). Finding the window: an app like msedge_proxy.exe hands off to another process (msedge.exe) and exits, so the window is not owned by the started process. Wait up to the existing timeout for a NEW top-level visible window that appeared after the launch (compare the window list before and after), preferring one whose process is the started exe or its child; report that window like a named launch does today. Keep the existing behaviour for plain names.",
         "Tests first: launch.test.ts for the parser (quoted path with spaces + args, unquoted path, a path that is a refused tool, a relative path refused, a plain name unchanged, 300 limit) and helper.test.ts for the request the helper is sent (exe + args). The helper script itself cannot run here (no Windows): keep its argument handling small and covered by the helper.ts request tests; do not add pwsh to the test command."],
  test="launch.test.ts: the owner's Edge line parses to exe 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge_proxy.exe' and the 4 arguments; 'C:\\Windows\\System32\\cmd.exe /c dir' is refused; 'notepad' still resolves as today. helper.test.ts: a command-line launch sends exe and args to the helper.",
  out="the minion and overlord page layout (cards d58, minion); any allow-list or approval step (prototype open mode); running anything on effibit01 or ryzen."),
]


def body(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"]]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged first; build on main as it is then).\n\n" if c["after"] else "")
    brief = ('Approved Trellis beta batch v0.11.4 (Cheng 1 Dec: "rebuild with all the changes now"). '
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
                            "Blocked: waits for the v0.11.4 card(s) " + ", ".join(f"{k} ({ids.get(k, '?')})" for k in c["after"]) +
                            " to merge first (they edit the same CSS files). Unblock after their merge."], capture_output=True)
        s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
                            "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
                            "--delivery-mode", "notify+wake", tid], capture_output=True).returncode
        print(c["key"], tid, c["who"], "blocked" if c["after"] else "ready", "sub", s)
    if not CREATE:
        print(f"{len(CARDS)} cards; every body parsed (owns, accept, repo) - dry run only, nothing created")


if __name__ == "__main__":
    main()
