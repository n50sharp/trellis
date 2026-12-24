"""v0.11.5 card script: R100 desktop apps on the canvas as a live picture the agent sees; D59 minion Watch/Learn on an add-on tab;
D60 minion Watch/Learn + Open app buttons behave/highlight like the overlord. Cheng 2 Dec: "Yes, build D59 and R100 as v0.11.5 now",
then "add on to it ... highlight when selected".

Usage: python3 scripts/v0115_cards.py            (dry run)
       python3 scripts/v0115_cards.py --create   (creates the cards, subscribes topic 27249)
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
 dict(key="shot", who="t3-claude", pts=5, after=[],
  title="R100a (v0.11.5): a desktop window started by Open app has a picture and is listed as a pane; the agent can see it",
  owns=[f"{P}/pane/src/desktop/**", f"{P}/aux-node/src/pane_route.ts", f"{P}/aux-node/src/pane_route.test.ts", f"{P}/aux-node/src/panes.ts",
        f"{P}/aux-node/src/panes.test.ts", f"{P}/tools/src/vision.ts", f"{P}/tools/src/vision.test.ts", f"{P}/tools/src/app_op.ts",
        f"{P}/tools/src/app_op.test.ts", f"{P}/mission/src/openapp/minion.ts", f"{P}/mission/src/openapp/minion.test.ts", LEARN],
  accept=STEST,
  steps=["Why (the owner, 2 Dec): 'when i open an app in the effibit01, it open separate from the canvas and the agent cannot see' it. "
         "Read the row first: grep -n '^| R100 ' CHANGELOG.md. Today Open app starts a desktop app (R81/R98, startDesktopApp in "
         "mission/src/openapp/minion.ts -> NodeDesktop.launch) and answers pane_id 'desktop:<handle>' with window {title, process, pid}, "
         "but nothing keeps that window as a pane: it has no picture, is not in the pane list, and the agent only reads its controls as "
         "text (desktop_snapshot). Find code with Trail: trail ask 'desktop launch open app', trail ask 'minion pane screenshot', "
         "trail ask 'vision tool pane id'. Read .trail/learnings/2026-12-01-r81-* and 2026-11-30-desktop-ops-wired-on-the-node-heng.md.",
         "Picture: the UIA helper (pane/src/desktop/helper/uia-helper.ps1 + helper.ts) gains one read-only op 'capture' {window} -> "
         "{jpeg base64, w, h}: PrintWindow with PW_RENDERFULLCONTENT (flag 2) into a bitmap of the window rect (works for Edge/Chromium "
         "and minimised-then-restored windows; if PrintWindow returns 0 fall back to CopyFromScreen of the rect), scaled to at most 1280 px wide, "
         "JPEG quality about 70. It runs in the owner's desktop session like every other helper op. NodeDesktop gets shot(paneId) -> {jpeg,w,h}. " + NOWIN,
         "Pane list: NodeDesktop keeps the windows Open app started (pane_id desktop:<handle> -> {title, app, window_query, opened_at}); "
         "a window that is gone (closed by the owner) drops out on the next look. The node's pane list (the R51 'list' op in "
         "aux-node pane_route.ts, and the minion page's /mission/api/minion/panes rows) includes these rows with source 'desktop', "
         "title and app 'desktop:<name>'. The R51 'screenshot' op (pane_route.ts capturePane) answers a desktop:<handle> pane with "
         "'data:image/jpeg;base64,...' from NodeDesktop.shot, so the overlord's existing minion-panes/frame route shows it with no change there.",
         "Agent sees it: the vision tool (tools/src/vision.ts, image: a pane id) accepts a desktop:<handle> pane id and takes the picture "
         "through the node's desktop (the same pane.act kind desktop path desktop_snapshot uses, new action 'shot'); desktop_snapshot's "
         "description tells the agent it can look at the picture with the vision tool. Keep the trust gate and the redaction rules as they are "
         "(the picture is untrusted app content).",
         "Tests first: helper op parse + fake capture, NodeDesktop registry (add on launch, drop when gone), pane_route list + screenshot "
         "for a desktop pane, vision tool with a desktop pane id (fake host). Linux: no desktop -> the list has no desktop rows, nothing breaks."],
  test="With FakeUia: Open app starts 'notepad' -> pane list has a row desktop:<handle> source desktop; screenshot op on it returns data:image/jpeg; the vision tool given that pane id gets a picture; after the fake window closes the row is gone.",
  out="the page side (canvas pickers and the picture view, card R100b); clicking on the picture from the page; any change on effibit01 or ryzen."),
 dict(key="minion", who="t3-agy", pts=3, after=[],
  title="D59 D60 (v0.11.5): minion Watch/Learn works on an add-on tab; Watch/Learn and Open app buttons match the overlord",
  owns=[f"{S}/minion-operate.mjs", f"{S}/minion-operate.test.mjs", f"{S}/minion-operate.html", f"{S}/minion-operate.css",
        f"{S}/learn.mjs", f"{S}/learn.test.mjs", f"{S}/open-app.mjs", f"{S}/open-app.test.mjs", f"{P}/mission/src/minionui/**",
        f"{P}/mission/src/learn/**", f"{P}/mission/src/browserext/http.ts", f"{P}/mission/src/browserext/browserext.test.ts", UX, LEARN],
  accept=MTEST,
  steps=["Why (the owner, 2 Dec): 'The brower-extension for the effibit01 watch and learn seem to be broken, I cannot click on the watch/learn' "
         "and 'the watch/leav and open app button behavior should be the same as the overlord. highlight when selected'. Read the rows: "
         "grep -n -E '^\\| (D59|D60) ' CHANGELOG.md. Find code with Trail: trail ask 'minion page watch learn getPane', trail ask 'browser learn rec start'.",
         "D59: minion-operate.mjs mountLearn getPane returns null for a pane with source 'browser_ext' (a tab the browser add-on attached), so "
         "the Watch/Learn button only opens the skills list. Make it start learning on that tab through the same node routes the add-on's side "
         "panel uses (/mission/api/browser/learn/status, /learn/rec/start + /learn/api/start, stop routes; see browser-ext/src/sidepanel_api.ts "
         "startWatchLearn and mission/src/browserext/http.ts), authorised as the owner on the page (the page's own session, not the add-on's "
         "token; add a page-auth path in http.ts if the routes only accept the add-on token). Stop, review and keep/drop work like for a "
         "normal pane. Panes opened on this machine keep today's path.",
         "D60: on the minion page the Watch/Learn and Open app buttons must look and behave exactly like the overlord page's (R94): Open app plain "
         "until clicked, highlighted (btn-primary) while its box is open; Watch/Learn highlighted while it is open or recording; same order, size, "
         "colours and hover. Compare the two pages side by side in the headless browser first and fix every difference you see on the minion page "
         "(classes, the theme stylesheet it loads, the local adapter in minion-operate.mjs). " + SHOTS + " Include Open app open and Watch/Learn "
         "on, on both pages, so the highlight can be compared.",
         "Tests first: minion-operate.test.mjs (Watch/Learn on a browser_ext pane calls the browser learn routes; on a local pane the old path), "
         "open-app/learn tests for the highlight classes on the minion page."],
  test="minion page: select a browser_ext pane, press Watch/Learn with a name -> POST /mission/api/browser/learn/rec/start (and api/start) for that tab; Open app button gets btn-primary while open and loses it when closed; Watch/Learn gets the live highlight while recording.",
  out="desktop panes and pictures (cards R100a/R100b); the browser add-on itself; the overlord page."),
 dict(key="canvas", who="t3-agy", pts=3, after=["shot", "minion"],
  title="R100b (v0.11.5): desktop apps appear in the canvas pickers and show as a live picture, overlord and minion pages",
  owns=[f"{S}/operate.mjs", f"{S}/operate.test.mjs", f"{S}/operate.css", f"{S}/minion-operate.mjs", f"{S}/minion-operate.test.mjs",
        f"{S}/minion-operate.css", f"{S}/minion-operate.html", f"{S}/open-app.mjs", f"{S}/open-app.test.mjs",
        f"{P}/aux-node/src/minion_pages.ts", f"{P}/aux-node/src/minion_pages.test.ts", f"{P}/mission/src/canvasstate/**",
        f"{P}/aux-node/src/wire_ui_overlord.ts", UX, LEARN],
  accept=MTEST,
  steps=["Why: R100 (grep -n '^| R100 ' CHANGELOG.md). Card R100a (merged before this one starts) made every desktop window that Open app "
         "started a pane: listed with source 'desktop' and pane_id desktop:<handle>, with a JPEG picture from the R51 screenshot op. "
         "Today open-app.mjs keeps a desktop start out of the pickers (operate.mjs onAppOpened and minion-operate.mjs onOpened return early); "
         "read .trail/learnings/2026-12-01-r81-open-app-desktop-form-and-heng.md. Find code with Trail: trail ask 'canvas shot view minion pane frame'.",
         "After a desktop start, select the new pane on the canvas like a web open (keep the 'started' line in the Open app box). A desktop pane "
         "shows as a picture refreshed about once a second while it is on screen (reuse the overlord's createShotView used for minion panes; "
         "on the minion page add GET /mission/api/minion/desktop-frame?pane_id= in aux-node/src/minion_pages.ts answering {image, at} from "
         "the node's desktop, owner page auth like the other minion routes; for the overlord's own machine add the same through the overlord's "
         "canvas state routes). The picture keeps the window's aspect ratio (D56 letterbox rules). A closed window shows 'This app was closed' "
         "and drops out of the picker. Close app on a desktop pane keeps answering 'not supported' for now (say so in the box, do not hide the button).",
         "Tests first: operate.test.mjs and minion-operate.test.mjs (a desktop start selects the pane, the picture view polls the frame route, "
         "a gone pane is dropped), minion_pages test for desktop-frame. " + SHOTS + " Include a desktop pane picture (fake JPEG) on both pages."],
  test="minion page: rows with source desktop appear in the picker; selecting one polls /mission/api/minion/desktop-frame and paints the image; overlord: a minion desktop pane uses minion-panes/frame; a desktop start selects the new pane.",
  out="taking the picture itself (R100a); clicking or typing on the picture; the browser add-on; Watch/Learn (card D59 D60)."),
]


def body(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"]]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged first; build on main as it is then).\n\n" if c["after"] else "")
    brief = ('Approved Trellis beta batch v0.11.5 (Cheng 1 Dec: "Yes, build D59 and R100 as v0.11.5 now"). '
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
