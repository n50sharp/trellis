"""v0.11.4 part 2 card script: R99 Open app "Open in my real browser" (the machine's own Edge/Chrome, the Trellis browser
extension attaches the new tab by itself), overlord and minion. Cheng 1 Dec: "Have it 0.11.4. Build it in".

Usage: python3 scripts/v0114b_cards.py            (dry run)
       python3 scripts/v0114b_cards.py --create   (creates the cards, blocked ones get a 'waits for' comment, subscribes topic 27249)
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

P = "aux/packages"
EXT_TEST = ("cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match --filter @trellis/browser-ext "
            "--filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok")
WHY = ("Why (the owner, 1 Dec): Google sign-in refuses Trellis's own hidden browser ('this browser may not be secure'). The owner: "
       "'Provide an option to open in a real browser and automatically attach to it thru browser-extension. Need it for both overlord and minion.' "
       "Read the row first: grep -n '^| R99 ' CHANGELOG.md. Today the Trellis browser extension (aux/packages/browser-ext, MV3) is paired once "
       "with a node (ticket, POST /mission/api/browser/pair), keeps one WebSocket session with backoff reconnect, and the owner attaches tabs by hand "
       "(attach_tab in background.ts); attached tabs become panes x-<tab>-<session> through mission/src/browserext (BrowserExtService) and "
       "aux-node/src/browser_ext.ts, and show on the canvas. Find code with Trail: trail ask 'browser extension attach tab', trail ask 'open app route'.")

CARDS = [
 dict(key="ext", who="t3-claude", pts=5, after=[],
  title="R99a (v0.11.4): extension opens and attaches a tab on request; node starts the real browser and waits for it",
  owns=[f"{P}/browser-ext/src/**", f"{P}/browser-ext/manifest.json", f"{P}/browser-ext/package.json", f"{P}/mission/src/browserext/**",
        f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext.test.ts", f"{P}/aux-node/src/wire_services.ts", LEARN],
  accept=EXT_TEST,
  steps=[WHY,
         "Extension: add a node-to-extension message open_tab {req_id, url} (protocol.ts). background.ts creates a normal tab in the owner's browser (chrome.tabs.create, active), waits for it to load, attaches it exactly as attach_tab does (DebuggerTabDriver.attachTab), sends tab_attached as today, and answers open_tab_result {req_id, ok, tab?, error?}. Announce the capability: hello caps gains 'open_tab'. Keep the existing navigation protocol block (only http and https). Bump the extension version in manifest.json (the owner reloads the extension once after the install). Do not edit package.json dependencies (version field only if the build reads it).",
         "Node: BrowserExtService.openTab(url, opts) -> the new pane view. If a paired session with cap open_tab is connected, send open_tab and wait (30 s) for the result. If none is connected, call opts.launchBrowser() (starts the machine's real browser in the owner's desktop session), then wait up to 45 s for a session with open_tab to connect and send open_tab. If still none: throw a BrowserExtError with a plain message: 'Started your browser, but the Trellis browser add-on did not connect. Install it and pair it once (Menu > Connect my browser), then try again.' An older extension without the cap: 'Update the Trellis browser add-on (reload it) to use Open in my real browser.'",
         "Wiring (aux-node): give openTab a launchBrowser that uses the desktop launcher already in @trellis/pane (src/desktop/launch.ts launchDesktopApp, R81/R98, which starts apps in the owner's session through the user-session helper): try the Start-menu name 'Microsoft Edge', then 'Google Chrome'. On a machine without a desktop session (the Linux minion container) the launcher fails: pass its message through ('No desktop browser on this machine'). Expose openTab where the Open app routes can reach it on BOTH the overlord's own node and a minion (the same service object both page servers use); the route changes themselves are card ui.",
         "Tests first: browser-ext tests for open_tab (tab created, attached, result sent; non-http refused) and mission browserext tests for openTab (connected session path; launch-then-wait path with a session connecting after launch; timeout message; old extension without the cap). No live browser on this machine is needed: use the existing fakes."],
  test="openTab: with a connected open_tab session the extension gets open_tab and the returned pane id is x-<tab>-<session>; with none, launchBrowser is called once and a session connecting 2 s later gets open_tab; with none ever, the plain 'did not connect' message after the wait; ftp:// refused.",
  out="the Open app box, page buttons and HTTP routes (card ui); running anything on effibit01 or ryzen; installing the extension anywhere."),
 dict(key="ui", who="t3-agy", pts=3, after=["ext"],
  title="R99b (v0.11.4): Open app 'Open in my real browser' choice, overlord and minion pages, routed to the chosen machine",
  owns=[f"{S}/open-app.mjs", f"{S}/open-app.test.mjs", f"{S}/minion-operate.mjs", f"{S}/minion-operate.test.mjs", f"{P}/mission/src/openapp/**",
        f"{P}/aux-node/src/minion_pages.ts", f"{P}/aux-node/src/minion_pages.test.ts", UX, LEARN],
  accept=TEST,
  steps=[WHY + " This card builds on card R99a (merged before this one starts): BrowserExtService.openTab(url) exists on every node.",
         "Open app box (open-app.mjs, used by the overlord page and, through a local adapter in minion-operate.mjs, by the minion page): add a checkbox 'Open in my real browser' under the address field, off by default, shown for web addresses (not for desktop app names). When ticked, Open sends real_browser: true with the address. While it waits show 'Opening in your browser...'; on success select the new pane on the canvas like a normal Open (onOpened with the returned pane); on error show the server's message in the box.",
         "Routes: overlord POST /mission/api/missions/<id>/open-app with real_browser true: for the overlord's own machine call the local BrowserExtService.openTab(url); for a minion forward to that minion the same way a normal Open app is forwarded today (mission/src/openapp, minion.ts) with real_browser true. Minion POST /mission/api/minion/open-app (aux-node/src/minion_pages.ts) with real_browser true calls that minion's openTab. Answer the pane like a normal open (node_id, pane_id x-..., title). Without real_browser everything behaves exactly as today.",
         "Tests first: open-app.test.mjs (checkbox hidden for app names, sent when ticked, waiting text, error text), mission openapp tests (local and forwarded real_browser paths), minion_pages test (real_browser path). " + SHOTS + " Include the box with the choice ticked on both pages."],
  test="open-app.test.mjs: the real-browser checkbox posts real_browser true; openapp service: real_browser on the overlord calls openTab locally and for a minion forwards real_browser; minion_pages: real_browser calls openTab and returns its pane.",
  out="the extension and openTab itself (card R99a); the minion header layout and Close app / Watch-Learn (card t_1b11d437, merged before this card starts); the Open app box stacking (D58, merged)."),
]


def body(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"]]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged first; build on main as it is then).\n\n" if c["after"] else "")
    brief = ('Approved Trellis beta batch v0.11.4 (Cheng 1 Dec: "Have it 0.11.4. Build it in"). '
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
