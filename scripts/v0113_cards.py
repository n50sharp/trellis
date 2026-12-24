"""v0.11.3 card script: D56 (God's Eye View picture flips), D57 (minion Connect my browser address wrap), R92 (minion all
minimized keeps bar size), R93 (Menu 5% see-through on both pages), R94 (Open app / Watch-Learn highlight).
Cheng 1 Dec: "After you finish start the next build v0.11.3 with those changes" and "Fold everything into v0.11.3 and replace
the GitHub v0.11.3" (v0.11.3 already holds D55 voice fix + R91 Open app 120 characters).

Usage: python3 scripts/v0113_cards.py            (dry run: checks every body parses, prints every card)
       python3 scripts/v0113_cards.py --create   (creates the cards, the blocked one gets a 'waits for' comment, subscribes topic 27249)
"""
import importlib.util, json, os, subprocess, sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CREATE = "--create" in sys.argv
spec = importlib.util.spec_from_file_location("v0111", os.path.join(REPO, "scripts/v0111_cards.py"))
sys.argv = ["x"]; m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
S = "aux/packages/mission/static"
LEARN, UX = ".trail/learnings/**", "docs/ux/v0113/**"
COMMON = m.COMMON.replace("docs/v0111-plan.md and ", "").replace("The evidence per item is in the owner's", "The owner's")
TEST = "cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match --filter @trellis/mission test && echo accept-ok"
SHOTS = ("Check it in a real headless browser (chrome-headless-shell) on BOTH static pages (operate.html and minion-operate.html, "
         "served from the package's static folder with fake data where needed) and commit 1440x900 and 390x844 screenshots under docs/ux/v0113/.")

CARDS = [
 dict(key="layout", who="t3-claude", pts=3, after=[],
  title="D56 D57 R92 R93 (v0.11.3): canvas picture fits 16:9, minion address wraps, minimized bar keeps size, Menu 95% solid",
  owns=[f"{S}/operate.css", f"{S}/minion-operate.css", f"{S}/v0113_layout.test.mjs", UX, LEARN],
  accept=TEST,
  steps=["Read the owner's rows first: grep -n '^| D56 \\|^| D57 \\|^| R92 \\|^| R93 ' CHANGELOG.md.",
         "D56: the picture of a pane open on another machine (.canvas-shot, R51) is width 100% / height auto with no aspect ratio, while "
         "its canvas box is 16:9 with overflow auto (.canvas-view). A screen taller than 16:9 makes the picture taller than the box, a "
         "scrollbar appears, the picture shrinks, the scrollbar goes, round and round (the owner sees it flip). Give .canvas-shot "
         "aspect-ratio 16 / 9 with object-fit: contain (and a dark letterbox background) in operate.css AND minion-operate.css (add the "
         "rule there if the minion page has its own canvas picture), so a picture of any shape is letterboxed inside the box and the "
         "box never gets a scrollbar from it.",
         "D57: minion page, Menu > Connect my browser: the long node address (code inside dd of .browser-facts) runs past the dialog. "
         "In minion-operate.css give .browser-facts dd min-width 0 and overflow-wrap anywhere (word-break break-word as a fallback) so it "
         "wraps like the overlord's; make the overlord's operate.css rule the same so both pages match.",
         "R92: minion page: with all three panels minimized (.operate-left.all-minimized, set by card-size.mjs) the minimized strip "
         "stretches to the full height. Keep the strip at its normal one-row height at the top (for example align-content start on the "
         "all-minimized grid and no stretch on the strip) so the page background shows below it. Check the overlord page's "
         "all-minimized state too and make it behave the same if it also stretches.",
         "R93: the Menu pull-down on both pages (operate.css .operate-menu, minion-operate.css .menu) becomes 5% see-through, i.e. 95% "
         "solid: use the panel's own background colour at alpha 0.95 (rgba or color-mix), not opacity on the whole element (text must "
         "stay fully solid). No blur.",
         "Write v0113_layout.test.mjs that reads both CSS files and asserts each rule above exists (selector and property), so a later "
         "edit cannot drop them silently. " + SHOTS + " Include: a tall picture in the canvas (no scrollbar), the minion Connect my "
         "browser dialog with a 70-character address, the minion page with all three panels minimized, and the open Menu on both pages."],
  test="v0113_layout.test.mjs: .canvas-shot has aspect-ratio 16 / 9 and object-fit contain in both CSS files; .browser-facts dd has "
       "min-width 0 and overflow-wrap anywhere in both; the all-minimized grid does not stretch its strip; the Menu background alpha "
       "is 0.95 on both pages and neither menu rule uses opacity.",
  out="any JavaScript change, the Open app and Watch/Learn buttons (card hl), the browser extension's picture stream."),
 dict(key="hl", who="t3-agy", pts=2, after=["layout"],
  title="R94 (v0.11.3): Open app button plain until clicked, Watch/Learn highlighted while on, overlord and minion pages",
  owns=[f"{S}/open-app.mjs", f"{S}/open-app.test.mjs", f"{S}/learn.mjs", f"{S}/learn.test.mjs", f"{S}/operate.css",
        f"{S}/minion-operate.css", UX, LEARN],
  accept=TEST,
  steps=["Read the owner's row first: grep -n '^| R94 ' CHANGELOG.md.",
         "Open app: open-app.mjs makes the canvas header button with classes 'btn btn-primary btn-small open-app-btn', so it is always "
         "highlighted. Make it a plain button (btn btn-small open-app-btn) and add the highlight only while its Open app dialog is open "
         "(btn-primary or an is-active class plus aria-expanded true), removed again when the dialog closes by any path (Open, Cancel, "
         "Escape, clicking outside). Both pages use this file (the minion page through its local adapter), so one change covers both.",
         "Watch/Learn: learn.mjs makes 'btn sm learn-toggle' and only changes its text to 'Watching/Learning...' while live. While it is "
         "on, give it the same highlight as the active Open app button (and aria-pressed true); plain again when it stops by any path "
         "(the button, Stop, the session ending, a page refresh that finds no live session). Add CSS only if the existing btn-primary "
         "look is not enough, in operate.css and minion-operate.css, matching each other.",
         "Update open-app.test.mjs and learn.test.mjs first (tests before code). " + SHOTS + " Include each button off and on, on both pages."],
  test="open-app.test.mjs: the button has no highlight class at mount, gets it when the dialog opens, loses it on each close path. "
       "learn.test.mjs: plain at mount, highlighted and aria-pressed true while live, plain again after stop and after a session-ended event.",
  out="what Open app or Watch/Learn do; the canvas picture, Menu, browser dialog and minimized strip rules (card layout)."),
]


def body(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"]]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged first; build on main as it is then).\n\n" if c["after"] else "")
    brief = ('Approved Trellis beta batch v0.11.3 (Cheng 1 Dec: "After you finish start the next build v0.11.3 with those changes"). '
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
                            "Blocked: waits for the v0.11.3 card(s) " + ", ".join(f"{k} ({ids.get(k, '?')})" for k in c["after"]) +
                            " to merge first (they edit the same CSS files). Unblock after their merge."], capture_output=True)
        s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
                            "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
                            "--delivery-mode", "notify+wake", tid], capture_output=True).returncode
        print(c["key"], tid, c["who"], "blocked" if c["after"] else "ready", "sub", s)
    if not CREATE:
        print(f"{len(CARDS)} cards; every body parsed (owns, accept, repo) - dry run only, nothing created")


if __name__ == "__main__":
    main()
