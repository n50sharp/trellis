"""v0.11.7 part 2: R104 the product name Trellis becomes Kheira everywhere the owner sees it (inside names later).
Cheng 2 Dec: "Trellis will be changed to Kheira from now onwards. All ui/ux the browser extension" + chose "Everything you see now; inside names later, carefully" and "Add it to v0.11.7 now".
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
 dict(key="kpages", who="t3-agy", pts=3, after=[],
  title="R104a (Kheira v0.1.0): every page and the browser add-on say Kheira instead of Trellis (visible text only)",
  owns=[f"{S}/**", "aux/packages/canvas/static/**", "aux/packages/browser-ext/**", "docs/ux/v0117/**", LEARN],
  accept=("cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match --filter @trellis/mission "
          "--filter @trellis/canvas --filter @trellis/browser-ext test && echo accept-ok"),
  steps=["Why (the owner, 2 Dec): 'Trellis will be changed to Kheira from now onwards. All ui/ux the browser extension. Will be mapped over. "
         "This is because trellis already a product name in palantir and is our competitor.' Read the row: grep -n '^| R104 ' CHANGELOG.md. "
         "Find visible text with: grep -rn -w Trellis aux/packages/mission/static aux/packages/canvas/static aux/packages/browser-ext (html text, "
         "titles, aria-labels, placeholders, alt text, tooltips, messages built in .mjs, the startup page, Welcome/setup/Team/Operation/minion "
         "pages, the version label 'Trellis beta vX' -> 'Kheira beta vX').",
         "Browser add-on: manifest name 'Kheira Browser Extension Beta', description, action title, side panel and popup text, notifications. "
         "Keep the add-on id/key and everything it uses to find the node (routes, storage keys) unchanged so a paired add-on keeps working.",
         "Keep EVERY inside name exactly as it is (the owner chose: inside names later, carefully): package names (@trellis/*), import paths, file and folder names, CSS classes and ids (trellis-*), storage keys, cookie and header names (Trellis-Login), environment variables (TRELLIS_*), API routes, event names, Windows service and task names (TrellisBoot, TrellisAux), install folders, tailnet host names, the trellisd/trellis binaries and code comments. Only text a person reads on screen changes. Where a test asserts visible text, update the expected text; where it asserts an inside name, leave it. ",
         "Check in headless Chromium (chrome-headless-shell) that operate.html, minion-operate.html, welcome.html and the startup page show "
         "Kheira and no visible Trellis (print document.body.innerText matches for /Trellis/), commit 1440x900 screenshots under docs/ux/v0117/. "
         "Run the unit tests in a subagent as your brief says."],
  test="a static test: no visible text node, title, aria-label, placeholder or alt in the page HTML/MJS output contains the word Trellis; the add-on manifest name is Kheira Browser Extension Beta",
  out="server and agent messages (card R104b); inside names (later, owner decision); installer, Windows service and tailnet names; any change on effibit01 or ryzen."),
 dict(key="kserver", who="t3-claude", pts=3, after=[],
  title="R104b (Kheira v0.1.0): messages from the server, the agents and the command line say Kheira instead of Trellis",
  owns=["aux/packages/mission/src/**", "aux/packages/aux-node/src/**", "aux/packages/agent-runtime/src/**", "aux/packages/tools/src/**",
        "aux/packages/cli/src/**", "aux/packages/pane/src/**", "aux/packages/skills/src/**", "aux/packages/fleet/src/**", LEARN],
  accept=("cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match --filter @trellis/mission "
          "--filter @trellis/aux-node --filter @trellis/agent-runtime --filter @trellis/tools --filter @trellis/cli --filter @trellis/pane "
          "--filter @trellis/skills --filter @trellis/fleet test && echo accept-ok"),
  steps=["Why (the owner, 2 Dec): 'Trellis will be changed to Kheira from now onwards ... because trellis already a product name in "
         "palantir and is our competitor.' Read the row: grep -n '^| R104 ' CHANGELOG.md. This card is every text a person reads that comes "
         "from the server side: API error and note messages (e.g. 'The Trellis browser add-on is not set up on X, so this opened in "
         "Trellis\'s own browser.' -> Kheira), approval cards, Agent Chat system lines, the agents' own system prompts and self-introduction "
         "(they must call the product Kheira when talking to the owner), tool descriptions an agent may quote, CLI help and printed text. "
         "Find them: trail ask 'owner visible message Trellis', grep -rn -w Trellis in the owned folders and decide per hit (visible string vs "
         "inside name).",
         "Keep EVERY inside name exactly as it is (the owner chose: inside names later, carefully): package names (@trellis/*), import paths, file and folder names, CSS classes and ids (trellis-*), storage keys, cookie and header names (Trellis-Login), environment variables (TRELLIS_*), API routes, event names, Windows service and task names (TrellisBoot, TrellisAux), install folders, tailnet host names, the trellisd/trellis binaries and code comments. Only text a person reads on screen changes. Where a test asserts visible text, update the expected text; where it asserts an inside name, leave it. ",
         "Tests first where a message is asserted; add one test that the add-on fallback notes and the agent system prompt say Kheira. "
         "Run the unit tests in a subagent as your brief says. List in the learning the visible strings changed per package and any you "
         "deliberately left (inside names)."],
  test="the open-app fallback notes and the agent system prompt contain Kheira and not Trellis; inside names (routes, headers, env vars) unchanged",
  out="the pages and the add-on (card R104a); the Go core and installer; inside names (later, owner decision); any change on effibit01 or ryzen."),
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
        cmd[-1:-1] = ["--initial-status", "blocked"]  # waits for the v0.11.7 part 1 cards (d66, r103)
        p = subprocess.run(cmd, capture_output=True, text=True)
        tid = json.loads(p.stdout[p.stdout.index("{"):])["id"]; ids[c["key"]] = tid
        subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "comment", tid,
                        "Blocked: waits for the v0.11.7 card(s) d66 (t_e0b0cd19), r103 (t_386c00c3) to merge first (they edit the same files). Unblock after their merge."], capture_output=True)
        s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
                            "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
                            "--delivery-mode", "notify+wake", tid], capture_output=True).returncode
        print(c["key"], tid, c["who"], "blocked", "sub", s)
    if not CREATE:
        print(f"{len(CARDS)} cards; every body parsed (owns, accept, repo) - dry run only, nothing created")


if __name__ == "__main__":
    main()
