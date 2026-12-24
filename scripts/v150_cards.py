"""Kheira v1.5.0 cards: the name aux goes, Windows installs in one step (docs/v1.5.0/README.md). Install only on Cheng's word.

Same structure, owner-locked tier/lane rules and checks as scripts/v140_cards.py. DRY RUN by default.
Usage: python3 scripts/v150_cards.py [--wave=N] [--only=k,k] [--md] [--body=key]     dry run (checks + table)
       python3 scripts/v150_cards.py --create --wave=N [--only=k]                    create ONE wave (orchestrator only)
"""
import fnmatch, json, os, re, subprocess, sys

REPO = "/home/ngom/fleet-workspaces/trellis-harness/trellis"
CARDS_TXT = "/home/ngom/trellis-demo/.deploy/1.5.0/cards.txt"
HOLD_TXT = os.path.join(REPO, "docs/v1.5.0/hold-create.txt")
ARGS = list(sys.argv[1:])
CREATE = "--create" in ARGS
P = "aux/packages"
AT, AR, MI, MS = f"{P}/tools/src/", f"{P}/agent-runtime/src/", f"{P}/mission/src/", f"{P}/mission/static/"
AN, PD, CTX = f"{P}/aux-node/src/", f"{P}/pane/src/desktop/", f"{P}/context/src/"
LEARN = ".trail/learnings/**"
D = "docs/v1.5.0/"
DESIGN = D + "README.md"
F = "/home/ngom/.local/bin/kheira-accept"
FACTORY = ("t3-claude", "t3-agy")
SUBSCRIBE = ["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
             "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
             "--delivery-mode", "notify+wake"]
FIELD_TOKENS = re.compile(r"\b(?:accept|owns|budget|harness|spec|repo|base):")
MAX_BODY = 6500
KINDS = ("fix", "diagnosis", "design", "build")


def ACC(*pkgs, py=None):
    parts = ([F + " " + " ".join(f"--filter @trellis/{p}" for p in pkgs) + " test"] if pkgs else [])
    parts += [f"python3 -I {py}"] if py else []
    return " && ".join(parts) + " && echo accept-ok"


def DOCACC(path, last="Cards"):
    """Diagnosis/design cards change no product file: the accept checks the findings file has its fixed sections."""
    return (f"test -s {path} && grep -q '^## Evidence' {path} && grep -q '^## Verdict' {path} && grep -q '^## {last}' {path} "
            "&& echo accept-ok")


def TR(*qs):
    return "Find the code with Trail (shell): " + "; ".join(qs) + "."


GO150 = ("OWNER DECISION (Cheng, 24 Dec 2026, verbatim). 'Rewrite the installation properly for windows. V1.5.0 will be the rename of aux. Start  the "
         "rename.' Applied: the build goes ahead; no install on any machine until he says so.")


BRIEF = ("Kheira v1.5.0 (the name aux goes; install only when Cheng says). Find code with "
         "Trail first (trail ask / callers / skeleton, as shell commands). Tests first. Add a Trail learning with `trail note` (decided / "
         "ruled out / watch out, naming file:line) and stage .trail/learnings in the same commit. No deploy, no install, no push. Commit after "
         "each step. If the work needs a file outside owns, stop and say so in the handoff.")
RULES = ("v1.5.0 RULES (every card). Owner rule 14 Dec: never guess a fix. Say in the handoff, line by line, what is VERIFIED (a run, a log "
         "line, a real response, a test) and what is a guess. Owner rule 12 Dec: every fix ships a test that fails before and passes after; "
         "quote both runs. Plain words in every text the owner sees. The design is " + DESIGN + " ; if this body and the design differ, this body wins and you say so.")
DIAG = ("\n\nDIAGNOSIS CARD: change NO product file. Reproduce or measure first, then explain. The findings file has exactly these sections: "
        "'## 1. Question', '## Evidence' (each run: time, stamp dir, the exact lines quoted), '## Verdict' (per question: PROVEN with the "
        "evidence line, or NOT PROVEN and what would prove it), '## Cards' (what the evidence says to change in the v1.4.0 cards, with their "
        "keys, or 'no change'). Raw logs go under the card's folder in docs/v1.4.0/, with no secret, token or owner personal data.")
DIAG17 = DIAG.replace("'## Cards' (what the evidence says to change in the v1.4.0 cards, with their keys, or 'no change')",
                      "'## Fix card proposal' (ONE fix card in the form of scripts/v140_cards.py, with exact owns from git ls-files, or 'no fix needed')")
DESIGNRULE = ("\n\nDESIGN CARD (chiefengineer writes, Reach reviews): read the code first and design to fit it. The file has '## 1. Question', "
              "'## Evidence' (what exists today, file:line), '## Options' (each with cost, risk, rollback), '## Verdict' (the recommendation "
              "and why the others lost; 'OWNER DECIDES' on open points), '## Cards' (the build card(s) in the form of scripts/v140_cards.py, "
              "with EXACT owns paths from git ls-files, never guessed). No product code.")
TAIL = ("RYZEN ONLY (owner rule): tests only through /home/ngom/trellis-demo/ryzen-test.sh <worktree> <packages>; never node --test, pnpm "
        "test or go test on this Linux box, not in a subagent either. effibit01 is never touched (no connection, no plan that needs it) unless "
        "the orchestrator brings Cheng's yes. Never Kheira's own install on Ryzen (no installer, no service restart, no POST /ops/restart). "
        "A builder installs NOTHING on Ryzen (no app, no exe, no package); a missing app is reported, not installed.")
WINBOX = ("\n\nIF YOU RUN ON A WINDOWS BOX (the factory may build this card on Ryzen): paths under /home/ngom and the trail command do not exist there. "
          "Find code with git grep. Tests: commit, then %USERPROFILE%\\factory\\bin\\kheira-test.cmd <package|go> [...] in the worktree (last line "
          "KHEIRA_TEST_END rc=0 = passed). Write the learning by hand as .trail/learnings/<date>-<slug>.md with the front matter of the newest "
          "file there and a new id. Keep LF line ends. The gate on the Linux box runs the accept line afterwards.")
LIVE = ("\n\nLIVE ON RYZEN DESKTOP (one live card at a time, the orchestrator keeps the order; chain cu1, cu2, cu12a, cu12b, cu12c, cu12d, cu12e, cu17a, cu15). Read "
        "docs/spikes/r75-uia-spike.md first (how a helper runs in the owner's session: a one-off /IT scheduled task for TRELLIS_UIA_USER; "
        "ssh ryzen). Tell the orchestrator before and after the run (topic 27249); input spikes move the owner's real mouse, so start one only "
        "when the orchestrator says Cheng is away or agrees. Check first that no other machine runs a mission (GET /mission/api/machines) and "
        "nobody else runs a harness. Work in one scratch folder you remove at the end; start and close only apps you opened; never press a "
        "fleet-wide Stop or restart; never lock the screen yourself; never touch Kheira's service. Do not install: an app that is not on Ryzen "
        "is written down as NOT INSTALLED, no more.")
HELD = "HELD"


def C(**c):
    c.setdefault("after", [])
    c.setdefault("hold", None)
    c.setdefault("live", False)
    c.setdefault("go", None)
    c.setdefault("owner", True)   # every v1.4.0 card is under the owner's 20 Dec direction
    c["cid"] = c["key"]  # accept_dryrun.py (kanban-build-orchestration) reads card["cid"] and body_of(card)
    return c


CARDS = [
 C(key="ax1", kind="build", who="t3-claude", pts=5, wave=1, go=GO150,
   title="v1.5.0 ax1: the source folder aux/ becomes auxiliary/, so Windows can check out the code",
   owns=["aux/**", "auxiliary/**", "core/**", "scripts/**", "bench/**", "packaging/**", "policy/**", "schema/**", "testdata/**", "README.md", "AGENTS.md",
         "THIRD_PARTY_NOTICES.md", ".gitignore", ".specify/memory/constitution.md", "docs/100-v132a-osiris-inner-pane.md", "docs/97-v131-a2-overlord-navigation.md", "docs/98-v131a-talk-end-of-speech-2s.md", "docs/app-ops.md", "docs/e2e004-acceptance.md", "docs/harness-vs-hermes.md", "docs/plan-ui-setup-first.md", "docs/test-tiers.md", "docs/traces.md", "docs/v0111-plan.md", "docs/v0112b-plan.md", "docs/INSTALL-WINDOWS.md", "docs/INSTALL.md", "docs/MANUAL.md", "docs/install/**", LEARN],
   accept=ACC("aux-node", "canvas", "tools", "skills", "fleet", py="scripts/test_windows_names.py"),   # the gate stops at 600 s; the merge runs the full set
   steps=["Why (SEEN LIVE by the owner): git on Windows refuses the top folder. Only the folder in the source tree changes here. The folder on an installed machine, with everything that reads or writes it, stays exactly as it is: that is a later card.",
          "First scripts/test_windows_names.py: every tracked path must be legal on Windows (reserved names with or without an ending, forbidden characters, a dot or space at the end, two names that differ only in case). Red on main, green at the end. scripts/ci.sh finds it by its name.",
          "Commit 1 is the pure git mv of the whole folder and nothing else, so the history follows and the reviewer sees no other change. Commit 2 holds the references.",
          "Then every live reference to the source path: release.sh, ci.sh, the test runner and its library, the tier map, the release scanner, go tests that read files there, bench, the e2e scripts, THIRD_PARTY_NOTICES, README, AGENTS and the live guides in docs/. Decide each hit by reading it: a source path changes; an installed path (/var/lib/trellis/aux, ProgramData, /run, /etc), a protocol word, a package name and a file name such as aux-windows-amd64.tar do not. List in the handoff the hits you left and why, grouped.",
          "scripts/ryzen-test.sh: the vendor cache on Ryzen is keyed by content, so a cached copy lies under the old folder name; take it from there under either name. The orchestrator already did this in /home/ngom/trellis-demo/ryzen-test.sh (compare).",
          "Not touched: old card scripts (scripts/v*_cards.py, scripts/s1*_cards.py), docs/v1.*/, specs/, and every existing learning. The release bundle's layout inside the tar must come out the same as before: compare the file lists of a bundle built from main and from this branch if the build runs here without the signing key (--unsigned), else say NOT DONE."],
   test="scripts/test_windows_names.py, red on main with aux/ named, green after the move; plus unit cases for each rule with made-up names",
   out="the folder on installed machines, install.ps1 and install.sh behaviour, any rename of a package, task, pipe or protocol word, any live run on Ryzen."),

 C(key="ax0", kind="design", who="chiefengineer", pts=3, wave=1, go=GO150,
   title="v1.5.0 ax0: design the move of the installed aux folder and a one-step Windows install",
   owns=[D + "ax0-installed-folder-and-installer.md", LEARN],
   accept=DOCACC(D + "ax0-installed-folder-and-installer.md"),
   steps=["Part A, the installed folder. The agent slots live in <root>/aux/{a,b,state.json,current} (core/internal/release/release.go, core/cmd/trellisd/serve_proc.go, core/internal/install/isolation.go, the built-in policy, backup and restore, mission/src/web/version.ts). They move to <root>/auxiliary. Find every reader and writer with trail.",
          "Upgrade from 1.5.0 without losing anything, for each way an upgrade reaches a machine: the owner runs the new installer; the Overlord sends an update to a minion (release.apply is run by the OLD core); the Linux package. Say who moves what, when, and what a power cut in the middle leaves behind.",
          "Going back. The agent slot can go back by itself during its first 10 minutes, and the core can be rolled back. 1.5.0 knows only the old folder. Weigh: keep the old folder untouched until the new version has proven itself, then remove it; or a move. Say what works after a rollback at each point.",
          "The starter on installed Windows machines (ProgramData/Trellis/aux-run.cmd and aux-slot.mjs, written by docs/install/windows-agent-part.ps1 or by hand) and the Linux one (docs/install/linux-agent-part.sh) name the old folder, and no update replaces them. After the change they must start the right slot under either version, also on a machine updated from the Overlord.",
          "Part B, Windows in one step. install.ps1 -Overlord and the line for a minion must finish with the agent part running, with no second script and no 10-minute race: agent account and settings file, the two backup variables, the TrellisAux task, node.exe, the desktop-control user. An upgrade must keep an existing machine's settings and task. If the agent part cannot be staged the installer must stop with a plain error; today it prints one line and goes on.",
          "Decide what stays called aux and say why, using the list in docs/v1.5.0/README.md. Old backups must still restore. Say which facts about Windows are VERIFIED and which need a normal (not preview) Windows 11, and give the checklist for that test.",
          "End with the build cards: each at most 5 points, red-then-green test named, and the order."],
   test="none: a design. Every claim about today's behaviour carries file:line",
   out="product code, the source folder (ax1), a rename of protocol words, installing anything."),

 C(key="ax13", kind="design", who="chiefengineer", pts=3, wave=1,
   go=GO150 + "\n\nOWNER DECISION (Cheng, 24 Dec 2026, verbatim): 'No even for linux rename it.' It answers the ax0 recommendation that existing Linux "
      "machines keep the old folder, and overrides it.",
   title="v1.5.0 ax13: design the move of every folder called aux on Linux too, on machines that already run",
   owns=[D + "ax13-linux-folders.md", LEARN],
   accept=DOCACC(D + "ax13-linux-folders.md"),
   steps=["Add to docs/v1.5.0/ax0-installed-folder-and-installer.md; do not rewrite it. After v1.5.0 no Linux machine has a folder called aux once it was upgraded: the slots (/var/lib/trellis/aux), the agent state inside it (skills, voice files, databases), the settings (/etc/trellis/aux) and the sockets (/run/trellis/aux). Give each its new path. A new machine never makes the old ones.",
          "Existing machines move by themselves in the normal upgrade, with no hand step: who moves each folder, when (everything that has a file open is stopped), and what a power cut leaves. Never two copies of the state in use, and no loss of skills or settings: say how that is checked after the move.",
          "The two ways an upgrade reaches Linux: install.sh or the package on the machine, and an update sent by the Overlord, where the OLD core does the work and the old starter (/usr/local/sbin/trellis-aux-run) names all the old paths. If the second cannot move safely in the same step, say when it does move, without a person at the machine.",
          "Going back: the agent slot within its 10 minutes and the core at any time. 1.4.7 knows only the old paths. Mixed pairs of core and agent part must still find each other's sockets.",
          "Also the user install on Linux, the admin helper's allowed folder, the guard (hardline.cedar), the sandbox rule for /run (sandbox.go:235), the schema text, doctor, backup and restore, and the test rigs that name these paths. Protocol words, package names and unit names stay as ax0 4.6 says.",
          "End with the exact changes to the cards ax3, ax4, ax5, ax6, ax10 and ax11 of ax0, written out in full where a card changes, and any new card, each at most 5 points with its red-then-green test, waves and owns as in ax0. The simplest way that is safe wins; say what you left out."],
   test="none: a design. Every claim about today's behaviour carries file:line",
   out="product code, Windows (ax0 stands), a rename of protocol words, connecting to any machine."),

 C(key="ax2", kind="fix", who="t3-claude", pts=5, wave=2, after=["ax1"],
   go=GO150 + "\n\nOWNER DECISION (Cheng, 24 Dec 2026, verbatim): 'Fix it', on the question whether Kheira gets its own copy of Claude Code.",
   title="v1.5.0 ax2: on a Windows system install Kheira runs its own copy of Claude Code",
   owns=["core/internal/claudebridge/**", "core/internal/egress/bridge.go", "core/internal/egress/bridge_test.go", "core/cmd/trellisd/serve_egress.go",
         "auxiliary/packages/mission/src/welcome/api.ts", "auxiliary/packages/mission/src/welcome/claude_login.ts",
         "auxiliary/packages/mission/src/welcome/*.test.ts", "docs/INSTALL-WINDOWS.md", "docs/INSTALL.md", LEARN],
   accept=ACC("mission", "go"),
   steps=["Read PRIVATE NOTES below first. The repo is PUBLIC: the reason given there goes into no commit message, learning, doc, comment or test name. Write what the code does, not what was wrong before.",
          "On Windows, when Kheira runs as the system account, Claude Code is started only from Kheira's own folder under Program Files/Trellis. One rule, used by every caller: the core's bridge, its model list, and the Welcome page's status check and sign-in. PATH is not used there.",
          "The core makes that copy itself at start, so an upgrade needs no step from the owner: find the installed Claude Code as today, copy it into Kheira's folder under a temporary name, check the signature OF THE COPY (valid, signed by Anthropic, PBC), then rename it into place. A bad or missing signature is refused with a plain line, and the copy in use stays.",
          "It follows updates: when the installed Claude Code is newer, the same steps run again, at start and at most once a day. A running claude is never cut, and an older version never replaces a newer one.",
          "The PATH given to claude in this mode holds only folders a normal user cannot change. Say in the handoff what was left out.",
          "User-mode installs and Linux stay exactly as they are. The sign-in stays where it is: no new sign-in after the upgrade. When Claude Code is not installed at all, the message is the same as today."],
   test="red on main (quote): PATH offers a claude in a user's folder and Kheira's own copy exists, the own copy runs; no own copy yet, it is made and used; wrong signer, refused; newer and older version; user mode unchanged. The signature check behind a seam, with one real check on Windows listed for the orchestrator",
   out="how Claude is called, models, the sign-in flow, install.ps1, any live run on Ryzen."),
]


def tier(c):
    # OWNER-LOCKED (Cheng 10, 13 and 18 Dec 2026; do not change without his permission): tier decides the lane and the model.
    # complex (>=5 pts or tier= set) -> t3-claude Opus 5.5; normal (3-4 pts) -> 70% t3-claude Sonnet 5.5, 30% t3-agy; simple (<=2 pts) -> t3-agy.
    return c.get("tier") or ("complex" if c["pts"] >= 5 else "normal" if c["pts"] >= 3 else "simple")


# Cards not yet created get their lane from the owner's rule (all of v1.4.0).
PENDING = {c["key"] for c in CARDS}


def lanes():
    i = 0
    for c in sorted(CARDS, key=lambda c: (c["wave"], c["key"])):
        if c["key"] not in PENDING or c["who"] not in FACTORY:
            continue
        if c.get("lane_fixed"):  # cu19b only: Cheng ordered 'Give the task to agy not claude' (21 Dec 2026); skips the rotation and its counter
            continue
        t = tier(c)
        if t == "simple":
            c["who"] = "t3-agy"
        elif t == "complex":
            c["who"] = "t3-claude"
        else:
            c["who"] = "t3-agy" if i % 10 in (2, 5, 8) else "t3-claude"
            i += 1


def body_of(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"], "tier: " + tier(c)]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = (("This card starts after: " + ", ".join(c["after"]) + " (merged/done first; build on main as it is then).\n\n") if c["after"] else "")
    extra = (c.get("diag", DIAG) if c["kind"] == "diagnosis" else DESIGNRULE if c["kind"] == "design" else "") + (LIVE if c["live"] else "")
    review = ("Reviewers: chiefengineer and reach (never the author)." if c["who"] != "chiefengineer" else "Reviewer: reach (the author is chiefengineer).")
    g = c["go"] + "\n\n" if c["go"] else ""
    held = ("HELD CARD, created only on the orchestrator's release: " + c["hold"] + "\n\n") if c["hold"] else ""
    return ("\n".join(head) + "\n\n" + BRIEF + "\n\n" + c["title"] + "\n\n" + held + g + after + RULES + extra + "\n\nSteps, in order:\n" +
            steps + "\n\nTest to write first: " + c["test"] + "\n\nOut of scope: " + c["out"] + "\n\n" + review + private(c) + "\n\n" + TAIL + WINBOX + "\n")


def private(c):
    """Text for the builder that must not be in this public file: ~/trellis-demo/.deploy/1.5.0/<key>-private.txt, when it exists."""
    p = os.path.join(os.path.dirname(CARDS_TXT), c["key"] + "-private.txt")
    return "\n\n" + open(p).read().strip() if os.path.exists(p) else ""


def _overlap(a, b):
    if a == b:
        return True
    for x, y in ((a, b), (b, a)):
        if x.endswith("/**") and (y.startswith(x[:-2]) or y == x[:-3]):
            return True
        if "*" in x and fnmatch.fnmatch(y, x):
            return True
    return False


def ancestors(by, k, acc=None):
    acc = set() if acc is None else acc
    for a in by[k]["after"]:
        if a not in acc:
            acc.add(a)
            ancestors(by, a, acc)
    return acc


def run_card_mod():
    sys.path.insert(0, "/home/ngom/mission-control")
    sys.path.insert(0, "/home/ngom/mission-control/apps/factory-control")
    import run_card  # noqa: E402
    return run_card


def check():
    lanes()
    by = {c["key"]: c for c in CARDS}
    assert len(by) == len(CARDS), "duplicate key"
    rc = run_card_mod()
    warn = []
    for c in CARDS:
        k = c["key"]
        assert c["kind"] in KINDS, k
        # OWNER-LOCKED (Cheng 18 Dec 2026): all work goes to the Software Factory (t3-claude / t3-agy). Only design docs may go to chiefengineer.
        assert c["who"] in FACTORY or (c["who"] == "chiefengineer" and c["kind"] == "design"), (k, "all work goes to the factory")
        assert c["kind"] != "design" or c["who"] == "chiefengineer", (k, "designs are chiefengineer's")
        assert c["pts"] <= 5, (k, "split anything over 5 pts")
        assert all(a in by for a in c["after"]), k
        assert all(by[a]["wave"] < c["wave"] for a in c["after"]), (k, "after must be an earlier wave")
        assert len(c["title"]) <= 118 and c["title"].startswith("v1.5.0 "), (k, len(c["title"]))
        assert c["accept"].endswith("&& echo accept-ok") and "effibit" not in c["accept"], k
        assert LEARN in c["owns"], k
        assert c["go"] and re.search(r"Cheng, 2[01234] Dec 2026", c["go"]), (k, "every card quotes the owner's decisions it applies")
        if c["kind"] in ("diagnosis", "design"):
            prod = [o for o in c["owns"] if o != LEARN and not o.startswith(D)]
            assert not prod, (k, "diagnosis/design owns no product file", prod)
        if c["hold"]:
            assert "INSTALL ONLY ON ORCHESTRATOR REPORT" in "".join(c["steps"]) or k != "cu15", k
        b = body_of(c)
        if len(b) > MAX_BODY:
            warn.append(f"TOO LONG {k}: {len(b)}")
        owns, acc = rc.parse_card_fields(b)
        assert owns == c["owns"] and acc == c["accept"], (k, owns[:3], acc[:60])
        assert rc.resolve_repo(b, "/x") == REPO, k
        assert not FIELD_TOKENS.search(b.split("\n", 4)[4]), (k, FIELD_TOKENS.search(b.split("\n", 4)[4]).group(0))
        for o in c["owns"]:
            for flat in ("agent-runtime", "aux-node", "memory", "tools", "aux-sdk"):
                pre = f"{P}/{flat}/src/"
                if o.startswith(pre) and o.endswith(".test.ts") and "/" in o[len(pre):]:
                    raise AssertionError((k, "nested test never runs", o))
            if "*" in o:
                continue
            if not os.path.exists(os.path.join(REPO, o)) and not o.startswith(D):
                warn.append(f"{k}: new file {o}")
        c["_parsed"] = (len(owns), len(b))
    assert not [w for w in warn if w.startswith("TOO LONG")], [w for w in warn if w.startswith("TOO LONG")]
    # at most 3 factory cards per wave (Cheng 18 Dec); chiefengineer is not a factory job
    for w in {c["wave"] for c in CARDS}:
        n = [c["key"] for c in CARDS if c["wave"] == w and c["who"] in FACTORY]
        assert len(n) <= 3, (w, n, "more than 3 factory cards in one wave")
    # live Ryzen cards one at a time: never two in a wave, each chained to the previous one
    live = sorted([c for c in CARDS if c["live"]], key=lambda c: c["wave"])
    for a, b in zip(live, live[1:]):
        assert a["wave"] < b["wave"] and a["key"] in ancestors(by, b["key"]), (a["key"], b["key"], "live lane not chained")
    # no file owned twice in a wave; shared files chained by after
    for i, a in enumerate(CARDS):
        for b in CARDS[i + 1:]:
            shared = [(x, y) for x in a["owns"] for y in b["owns"] if x != LEARN and y != LEARN and _overlap(x, y)]
            if shared:
                assert a["wave"] != b["wave"], (a["key"], b["key"], "same wave, same file", shared[:2])
                assert a["key"] in ancestors(by, b["key"]) or b["key"] in ancestors(by, a["key"]), (a["key"], b["key"], shared[:2])
    return sorted(set(warn))


def hold_text():
    rows = ["# v1.5.0 held cards: written in scripts/v150_cards.py, NOT created until the condition is met.",
            "# Release one with: python3 scripts/v150_cards.py --create --wave=N --release=<key> (orchestrator, after the condition).",
            "# key | wave | who | condition"]
    rows += [f"{c['key']} | {c['wave']} | {c['who']} | {c['hold']}" for c in CARDS if c["hold"]]
    return "\n".join(rows) + "\n"


def opt(name):
    return [v for a in ARGS if a.startswith(f"--{name}=") for v in a.split("=", 1)[1].split(",") if v]


def main():
    warn = check()
    if "--write-hold" in ARGS:
        os.makedirs(os.path.dirname(HOLD_TXT), exist_ok=True)
        open(HOLD_TXT, "w").write(hold_text())
        print("wrote", HOLD_TXT)
        return
    if os.path.exists(HOLD_TXT):
        assert open(HOLD_TXT).read() == hold_text(), "hold-create.txt is stale: run --write-hold"
    for k in opt("body"):
        sys.stdout.write(body_of(next(c for c in CARDS if c["key"] == k)))
        return
    waves = [int(w) for w in opt("wave")]
    only, release = opt("only"), opt("release")
    if CREATE and len(waves) != 1:
        sys.exit("--create needs exactly one --wave=N (the orchestrator creates one wave at a time)")
    rows = [c for c in CARDS if (not waves or c["wave"] in waves) and (not only or c["key"] in only)]
    if CREATE:
        rc = run_card_mod()
        os.makedirs(os.path.dirname(CARDS_TXT), exist_ok=True)
        for c in rows:
            if c["hold"] and c["key"] not in release:
                print(c["key"], "HELD, not created:", c["hold"])
                continue
            b = body_of(c)
            assert rc.parse_card_fields(b) == (c["owns"], c["accept"]), c["key"]
            p = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "create", c["title"], "--assignee", c["who"],
                                "--workspace", "dir:" + REPO, "--priority", "10", "--body", b, "--json"],
                               capture_output=True, text=True)
            if p.returncode != 0 or "{" not in p.stdout:
                sys.exit(f"{c['key']}: create failed rc={p.returncode}: {p.stderr or p.stdout}")
            tid = json.loads(p.stdout[p.stdout.index("{"):])["id"]
            s = subprocess.run(SUBSCRIBE + [tid], capture_output=True).returncode
            with open(CARDS_TXT, "a") as f:
                f.write(f"{tid} {c['key']}\n")
            print(c["key"], tid, c["who"], "sub_rc", s, "-> cards.txt")
        return
    if "--md" in ARGS:
        print("| Key | Type | Wave | Pts | Builder | Tier | After | Live | Held | Title |\n|---|---|---|---|---|---|---|---|---|---|")
        for c in rows:
            t = c["title"].replace("v1.5.0 ", "").replace("|", "/")
            print(f"| {c['key']} | {c['kind']} | {c['wave']} | {c['pts']} | {c['who']} | {tier(c)} | {', '.join(c['after']) or '-'} | "
                  f"{'yes' if c['live'] else '-'} | {'HELD' if c['hold'] else '-'} | {t.split(': ', 1)[-1]} |")
        return
    print(f"{'wave':<4} {'key':<6} {'kind':<9} {'who':<13} {'tier':<8} {'pts':>3} {'owns':>4} {'body':>5} {'ttl':>3} {'after':<22} {'hold':<4} title")
    for c in rows:
        print(f"{c['wave']:<4} {c['key']:<6} {c['kind']:<9} {c['who']:<13} {tier(c):<8} {c['pts']:>3} {c['_parsed'][0]:>4} {c['_parsed'][1]:>5} "
              f"{len(c['title']):>3} {','.join(c['after']) or '-':<22} {'HELD' if c['hold'] else '-':<4} {c['title'][7:]}")
    print()
    for w in sorted({c["wave"] for c in rows}):
        ws = [c for c in rows if c["wave"] == w]
        fac = [c["key"] for c in ws if c["who"] in FACTORY]
        print(f"wave {w}: factory {len(fac)} ({', '.join(fac)}), other {', '.join(c['key'] + '/' + c['who'] for c in ws if c['who'] not in FACTORY) or '-'}")
    held = [c["key"] for c in rows if c["hold"]]
    print(f"total: {len(rows)} cards, {sum(c['pts'] for c in rows)} pts, {len({c['wave'] for c in rows})} waves; held {len(held)} ({', '.join(held)}); "
          f"live lane {' -> '.join(c['key'] for c in sorted([c for c in rows if c['live']], key=lambda c: c['wave']))}")
    for w_ in warn:
        print("note:", w_)
    print(f"{len(rows)} cards; every body parsed by fctl run_card (owns, accept, repo); no file owned twice in one wave; shared "
          "files chained by after; at most 3 factory cards per wave; live cards chained one at a time - dry run only, nothing created")


if __name__ == "__main__":
    main()
