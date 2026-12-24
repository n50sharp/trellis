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
P = "auxiliary/packages"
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
          "Find code with git grep. Tests: commit, then F:\\factory\\bin\\kheira-test.cmd <package|go> [...] in the worktree (last line "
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

# Final cards (after the review t_b0ee2c4d): shared texts.
GOLX = GO150 + ("\n\nOWNER DECISION (Cheng, 24 Dec 2026, verbatim): 'No even for linux rename it.' Applied: on Linux too no folder "
                "called aux is left once a machine was upgraded.")
GONAMES = GO150 + ("\n\nOWNER QUESTION (Cheng, 24 Dec 2026, verbatim): 'Make sure it not just aux, is there any other word that win11 dont "
                   "accept and use by kheira.'")
GOBOTH = GOLX + GONAMES[len(GO150):]
AX13 = D + "ax13-linux-folders.md"
AX0 = D + "ax0-installed-folder-and-installer.md"
AP = "auxiliary/packages/"
GO = "/home/ngom/.local/bin/go"
PSACC = "pwsh -NoProfile -File packaging/get/test-install.ps1 && python3 -I scripts/test_install.py"
PSBOTH = ("Best built on a Windows box. True on both systems: install.ps1 runs under Windows PowerShell 5.1 (powershell.exe, the guide's "
          "command) and under pwsh 7; packaging/get/test-install.ps1 passes under pwsh on Linux with no Administrator and no Windows-only "
          "command (the gate runs it there) and on Windows, where you run it yourself in the worktree under powershell.exe 5.1, never as Administrator; its result there goes in the handoff. On Ryzen nothing is written on "
          "drive C (owner rule, Cheng 24 Dec 2026: 'In ryzen machine use amy drive except c drive'): set TEMP and TMP to a folder on "
          "another drive for that run (the test file and the installer take their temp folders from there) and remove it afterwards. Both files stay "
          "plain ASCII with LF line ends. The python tests of the gate run on Linux: if you cannot run them, say NOT RUN.")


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

 # ---- Final build cards, after the review t_b0ee2c4d (docs/v1.5.0/ax13-linux-folders.md, section Cards). 13 cards, 54 points. ----

 C(key="ax3", kind="build", who="t3-claude", pts=5, wave=2, after=["ax1"], go=GOLX,
   title="v1.5.0 ax3: the core finds the agent slots, state, settings and sockets under either name, and tells the starter",
   owns=["core/internal/release/release.go", "core/internal/release/release_test.go",
         "core/internal/release/slots.go",            # NEW
         "core/internal/release/slots_test.go",       # NEW
         "core/cmd/trellisd/serve_proc.go", "core/cmd/trellisd/main.go", "core/cmd/trellisd/ctl_ops.go",
         "core/cmd/trellisd/ctl_ops_test.go", "core/cmd/trellisd/pane.go", "core/internal/api/pane_tools.go",
         "core/internal/api/pane_tools_test.go", "core/internal/api/pane_dial_other.go", "core/internal/install/isolation.go", "core/internal/install/isolation_test.go", LEARN],
   accept=ACC("go"),
   steps=["Design: " + AX13 + " section 5.2 and " + AX0 + " section 4.1. Why: a new machine makes no folder called aux; a machine that has one keeps working untouched.",
          "release.SlotsDir(root): the new folder (auxiliary) when it holds state.json; else the old one (aux) when it holds state.json; else the new one. NewManager (release.go:141), ReadStatus (release.go:199), activeAuxSlot (serve_proc.go:65) and the admin helper's default folder (isolation.go:44; a helper already registered keeps its argument) use it. No other product line joins the name.",
          "One function gives every place, each by its own rule: slots; state (Linux: inside the slots folder); settings (Linux: /etc/trellis/auxiliary when it holds a file, else /etc/trellis/aux when it exists, else the new one); sockets (Linux: /run/trellis/<last name of the slots folder>). It takes the settings parent and the run parent as arguments, so tests use temp folders. The core's two dial defaults use it: core/cmd/trellisd/pane.go:32 and core/internal/api/pane_tools.go:23 (returned by pane_dial_other.go:11). The pane default is asked at each dial, not at program load: ax15 moves the folders after load.",
          "trellisd ctl slot-dir: prints the folder of the active slot, exit 0; exit 1 and a plain line when none is active. --cmd prints 'set SLOT=' and 'set SLOTDIR=' for Windows. --sh prints six single-quoted lines for a shell: SLOTDIR, AGENT_STATE, AGENT_CONF, AGENT_RUN, TRELLIS_PANE_SOCKET, TRELLIS_CANVAS_SOCKET (the last two: what this core dials). It only reads; it opens no ledger. Add it to the usage text.",
          "Stage (release.go:316-319): a banned bundle is refused only while another slot is active (state.Current is not empty). With nothing active there is nothing to protect, and a new machine whose first trial failed must be able to take the same bundle again when the installer is run again.",
          "Nothing is moved, copied or deleted in this card, and no folder is made in a place that is not in use. Quote the line of CORE_SIZE_SKIP_BINARY_CHECK=1 bash scripts/core_size.sh before and after (56,448 of 60,000 on 24 Dec)."],
   test="slots_test.go TestFreshRootUsesAuxiliary (red on main: the folder is made under aux), TestOldFolderStaysInUse, TestBothFoldersNewWins, TestPlacesEachByItsOwnRule (new slots with old settings gives the new state, the old settings, the new run folder). release_test.go TestStageAgainAfterFailedFirstTrial (red on main: E_CONFLICT, quarantined) and a guard: with another slot active the banned bundle is still refused. ctl_ops_test.go TestCtlSlotDir, plain, --cmd and --sh, for a new root, an old root and no active slot (red on main: exit 2). isolation_test.go: a root with auxiliary/state.json gives --aux-root <Root>/auxiliary (red on main).",
   out="moving a folder, the installer, the starter text, the guard, backups, doctor."),

 C(key="ax6", kind="build", who="t3-claude", pts=5, wave=2, after=["ax1"], go=GOLX,
   title="v1.5.0 ax6: the agent side reads version, state, settings and its settings file under the new names or the old",
   owns=[AP + "mission/src/web/version.ts", AP + "mission/src/web/version.test.ts",
         AP + "aux-node/src/memory.ts", AP + "aux-node/src/memory.test.ts",
         AP + "aux-node/src/config.ts", AP + "aux-node/src/config.test.ts",
         AP + "memory/src/model-files.ts", AP + "memory/src/model-files.test.ts",
         AP + "agent-runtime/src/default_rules.ts", AP + "agent-runtime/src/default_rules.test.ts",
         AP + "mission/src/voice/assets.ts", AP + "mission/src/voice/assets.test.ts",
         AP + "mission/src/plan/skills_sync.ts", AP + "mission/src/plan/skills_sync.test.ts",
         AP + "canvas/src/server/config.ts",
         AP + "canvas/src/server/config.test.ts",     # NEW
         LEARN],
   accept=ACC("mission", "aux-node", "memory", "agent-runtime", "canvas"),
   steps=["Design: sections E2, E3 and 4.6 of " + AX0 + "; sections L1, L10, 5.1, 5.2 and 5.9 of " + AX13 + ".",
          "version.ts:84 readReleaseStateVersion: the parent of the agent state folder, then auxiliary/state.json, else aux/state.json, else state.json in that parent itself (on Linux the state folder is inside the slots folder, so today's path never exists there).",
          "Defaults when no argument and no variable is given. Agent state (memory.ts:38 and :54, model-files.ts:13 and :95, default_rules.ts:86-88, voice/assets.ts:114 and :121): Linux /var/lib/trellis/auxiliary/state, Windows <ProgramData>\\Trellis\\auxstate. Agent settings (aux-node config.ts:18 and :71, canvas config.ts:6 and :27): Linux /etc/trellis/auxiliary, Windows <ProgramData>\\Trellis\\auxconf. One rule everywhere, the core's: the new folder when it holds a file, else the old one when it exists, else the new one.",
          "The settings file: read auxiliary.toml, else aux.toml (aux-node config.ts:646, canvas config.ts:89). An error names the file that was read (config.ts:458, :474, :476). Comments and messages say auxiliary.toml.",
          "skills_sync.ts:247-249 forgets what it installed when the skills folder path differs from the stored one. A path that differs only by the folder name aux against auxiliary is the same folder after a move: keep the record and store the new path.",
          "Let each function take the platform, the variables and an 'exists' check as optional arguments, so both systems run in the tests on Linux. Change the text in place; do not merge the copies in this card.",
          "List in the handoff every other place under the packages that still builds a path with a folder or file called aux, and why you left it. The socket defaults are card ax16."],
   test="version.test.ts: only auxiliary/state.json gives the version (red on main: empty); only the old one still does; both, the new wins; state.json beside state/ is read (red on main). One test per default file, for linux and win32 with no variable (red on main). config.test.ts: auxiliary.toml is read; aux.toml alone is still read; with both the new one wins (red on main for the first and third). skills_sync.test.ts: a stored path under /var/lib/trellis/aux/state and a folder under /var/lib/trellis/auxiliary/state keeps the install record (red on main).",
   out="any rename of a package, flag or variable; renaming a file on disk (ax17); the sockets (ax16); the core."),

 C(key="ax7", kind="build", who="t3-claude", pts=4, wave=3, after=["ax3"], go=GO150,
   title="v1.5.0 ax7: the Windows system installer stops with a plain error when the agent part cannot be installed",
   owns=["packaging/get/install.ps1", "packaging/get/test-install.ps1", "scripts/test_install_overlord.py", "scripts/test_install.py", LEARN],
   accept=PSACC + " && python3 -I scripts/test_install_overlord.py && echo accept-ok",
   steps=["Design: sections E8 and 4.5 of " + AX0 + ". Today install.ps1 prints one line and goes on at lines 396, 406, 411 and 413.",
          "System install only. An install for one user (the default from a normal prompt, install.ps1:54 and :71-73) cannot stage the agent part: trellisd ctl needs Administrator (core/cmd/trellisd/main.go:122). It keeps today's behaviour, one line and a core-only install, and must still end with exit 0.",
          "System install, before anything on the machine is changed: fetch and check the agent bundle, its signature and owner-keys.json with the other files. Not in SHA256SUMS, not fetched or a wrong checksum stops the installer with a plain line and a non-zero exit code.",
          "Also before any change: the bundle's version against the installed agent part (trellisd ctl status). Older: stop, plain line. The same: say 'already at <version>' and do not stage. No agent part yet: stage.",
          "After the change has begun: a refused ctl stage or a failed copy of owner-keys.json ends the installer with a plain error. A machine that had an agent part gets its service started again first.",
          "A new switch -CoreOnly installs without the agent part and says so in one line; the existing fake-bundle tests use it.",
          "scripts/test_install.py:337-343 checks exact words of install.ps1 ('core-only install' among them) and runs at the merge: keep it green, and change it together with the words.",
          "Plain words for the owner: 'agent part', never 'aux bundle'. Exit codes stay as in the header of install.ps1. " + PSBOTH],
   test="test-install.ps1: the whole script in system mode with -From <a bundle whose list names the agent files but the tar is missing> -WhatIf ends non-zero and names the agent part (red on main: exit 0, 'checks passed'); the same bundle with -CoreOnly ends 0; the same bundle in user mode ends 0 with the core-only line; the same version already installed plans no staging.",
   out="starting the agent part (ax8), the upgrade of an existing machine (ax9), install.sh."),

 C(key="ax15", kind="build", who="t3-claude", pts=5, wave=3, after=["ax3"], go=GOLX,
   title="v1.5.0 ax15: on Linux the core moves the old agent folders to their new names by itself, at a start, when it is safe",
   owns=["core/internal/release/move_linux.go",       # NEW
         "core/internal/release/move_other.go",       # NEW
         "core/internal/release/move_linux_test.go",  # NEW
         "core/internal/release/starter.go",          # NEW
         "core/internal/release/starter_test.go",     # NEW
         "core/cmd/trellisd/main.go", "core/cmd/trellisd/ctl_ops.go", "core/cmd/trellisd/ctl_ops_test.go",
         "core/internal/events/events.go", "core/internal/events/events_test.go", "schema/v1/events.json", LEARN],
   accept=ACC("go"),
   steps=["Design: sections 5.3 and 5.4 of " + AX13 + ". Read the two tables of 5.4 first: the conditions and the steps are the card.",
          "The starter text of section 5.3 lives once, in starter.go; 'trellisd ctl slot-dir --starter' prints it. It exports TRELLIS_PANE_SOCKET, TRELLIS_CANVAS_SOCKET, TRELLIS_AUX_STATE and TRELLIS_AUX_CONFIG, so a 1.4.7 agent part finds its sockets and its voice files. The 1.4.x starter (docs/install/linux-agent-part.sh lines 66-70 at tag v1.4.7) is kept there as the one known old text.",
          "The mover runs in trellisd serve after the ledger is open and before the core reads the slots or dials an agent socket (the canvas path is taken once, in servePane, main.go:673). Only when the core's state folder is the system one (/var/lib/trellis/core): a core started with another --state-dir touches nothing under /etc/trellis or /run/trellis. It takes its paths, the systemctl runner and the clock as arguments.",
          "Conditions C1 to C4 of section 5.4. When one fails nothing on disk changes and one plain log line says why: 'agent folders: not moved: <reason>'. C3 reads which file the unit really starts (ExecStart of trellis-aux.service): no unit, or that file has the line '# kheira-starter 2', or it is byte for byte the 1.4.x text. For a starter made by hand the line ends with: run linux-agent-part.sh once.",
          "The steps of section 5.4 in that order: starter 2 (the old text kept as .bak-<date>), rename the slots folder (the state is inside it), rename the settings folder, remove the old run folder. Each rename is os.Rename with the parent folder synced. A half-done move is finished at the next start. Then one log line 'agent folders: moved' and a new ledger kind release.folders_moved (events.go:75-79, schema/v1/events.json:168). The kind also goes into the list in events_test.go:80 and has at least one payload field (for example moved).",
          "Once the core listens, on a system install: when trellis-aux.service is enabled and not active, start it (systemctl start --no-block). At every start, with no memory of who stopped it, so a core that died after the stop, or a stop that took longer than 20 seconds, cannot leave the agent part down. A start asked while the stop job still runs waits and is carried out when the unit has stopped (systemd source, read, not run): no retry loop. Count 'deactivating' as not active.",
          "Windows builds get an empty move_other.go. Quote the core_size line before and after."],
   test="move_linux_test.go, real folders in a temp root, a recording systemctl: TestMovesAll (red on main: no such code) leaves no old path, starter 2, the stop before the renames and the start after; TestKeptOldCoreBlocks (trellisd.lkg.sig.json says 1.4.7: nothing changes, the reason is logged); TestHandMadeStarterBlocks (ExecStart names another file); TestAgentPartWillNotStop; TestResumesAfterCut (new slots, old settings); TestOtherStateDirTouchesNothing; TestCoreDiedAfterRename (folders already new, unit enabled and not active: this start starts it). starter_test.go: the text has the marker, asks the core, exports the four names and falls back to the old paths.",
   out="Windows (ax9 moves there); a user install (it has no agent folder); the package script (ax10); the settings file (ax17); a move while the core is serving."),

 C(key="ax16", kind="build", who="t3-claude", pts=3, wave=3, after=["ax6"], go=GOLX,
   title="v1.5.0 ax16: the agent side puts its sockets in the new folder, or beside the socket path it was given",
   owns=[AP + "aux-node/src/api.ts", AP + "aux-node/src/api.test.ts", AP + "aux-node/src/main.ts", AP + "aux-node/src/main.test.ts", AP + "aux-node/src/panes.ts", AP + "aux-node/src/panes.test.ts",
         AP + "canvas/src/server/config.ts", AP + "canvas/src/server/config.test.ts", AP + "canvas/src/server/index.ts",
         AP + "aux-node/src/tailnet.ts", AP + "aux-node/src/tailnet.test.ts", AP + "cli/src/client.ts", AP + "cli/src/index.test.ts", "schema/v1/aux-api.json", LEARN],
   accept=ACC("aux-node", "canvas", "cli"),
   steps=["Design: sections L3, 5.3 and 5.7 (the table of mixed pairs) of " + AX13 + ".",
          "The default aux socket on Linux is /run/trellis/auxiliary/aux.sock (aux-node/src/api.ts:37, cli/src/client.ts:13). The trellis command tries the new path, then the old one when the new one is not there.",
          "The pane socket (panes.ts:711-722) and the canvas socket (canvas config.ts:7, :128-140): an explicit path, the variable and the settings file win as today. With none of them, the socket goes into the folder of the aux socket this process was given; with no aux socket given either, into /run/trellis/auxiliary. This is what keeps a machine with the old starter working: its core dials the old folder.",
          "Pass the folder as a hint, not as an explicit path, so the variable and the settings file still win over it. main.ts:170 passes the aux socket path to startPanes (a new optional field of PanesContext); one test proves that --aux-socket reaches the pane and canvas sockets.",
          "schema/v1/aux-api.json lines 10, 24, 25, 29, 30 and 33: the new Linux and Windows paths and the file name auxiliary.toml, with 'until 1.4.7: <old>' beside each. scripts/api_compat.py must still pass; say so with its output.",
          "Windows pipes do not change. Left over from ax6: the two messages in aux-node/src/tailnet.ts:165 and :202 say auxiliary.toml, not aux.toml."],
   test="panes.test.ts and config.test.ts (canvas): given /run/trellis/aux/aux.sock and nothing else, the pane and canvas sockets are in /run/trellis/aux (a guard: say whether it is green before); given nothing, all three are under /run/trellis/auxiliary (red on main); TRELLIS_PANE_SOCKET and [canvas] socket still win. index.test.ts (cli): the default is the new path (red on main), and the old socket is used when only it exists.",
   out="the core's side (ax3), the starter (ax15), any pipe name, any protocol word."),

 C(key="ax4", kind="build", who="t3-claude", pts=3, wave=4, after=["ax1"], go=GOBOTH,
   title="v1.5.0 ax4: the guard covers the new agent folder, and the core refuses an agent name Windows keeps for itself",
   owns=["core/internal/policy/builtin/hardline.cedar", "core/internal/policy/policy_test.go", "core/internal/policy/policy.go",
         "policy/golden/77_hardline_write_new_slots_dir_linux_forbid.json",     # NEW
         "policy/golden/78_hardline_write_new_slots_dir_windows_forbid.json",   # NEW
         "core/internal/accounts/testdata/outside_paths.json",
         "core/internal/winname/winname.go",          # NEW
         "core/internal/winname/winname_test.go",     # NEW
         "core/internal/accounts/accounts.go", "core/internal/accounts/accounts_test.go", LEARN],
   accept=ACC("go"),
   steps=["Design: sections E2 and 4.6 of " + AX0 + "; sections L11 and 5.10 of " + AX13 + ".",
          "hardline.cedar rule hl-harness-paths (lines 62 and 67): also forbid write and delete under /var/lib/trellis/auxiliary and *:/programdata/trellis/auxiliary. The old lines stay: old machines use the old folder. The Linux agent state is inside the slots folder, so it is covered. outside_paths.json: add the two new paths beside lines 53-54. If a pinned policy hash changes in a test, change the pin and name it in the handoff.",
          "winname.Reserved(name): the list of policy.go:757-775 moved to its own small package (con, prn, aux, nul, com0-9, lpt0-9, the three raised digits, conin$, conout$, clock$; any letter case; the part before the first dot counts, spaces and dots at its end do not). policy.go calls it; its own copy goes.",
          "accounts.Create (accounts.go:256) refuses such a name on every system, with this line: '\"con\" cannot be used as a name: Windows keeps it for itself. Choose another.' Not in ValidateName: that also runs on list, launch and remove (accounts.go:191, :313, :436; core/internal/proc/proc.go:311), and an agent that already has such a name must keep working."],
   test="the two new golden files, red on main (not forbidden by hl-harness-paths), green after. winname_test.go: con, CON, con.txt, 'con ', nul, prn, aux, com1, lpt9, conin$ are reserved; console, auxiliary, com10, nulls, a-con are not. accounts_test.go: Create of an agent called con is refused with the plain line (red on main: accepted); ValidateName of con still passes (a guard).",
   out="the names of skills, ops and shared packs (ax14); the installer; the sandbox rule; renaming anything that exists."),

 C(key="ax5", kind="build", who="t3-claude", pts=4, wave=4, after=["ax3"], go=GOLX,
   title="v1.5.0 ax5: backup, restore and doctor use the new agent folders and file name, and old backups still restore",
   owns=["core/internal/backup/backup.go", "core/internal/backup/restore.go", "core/internal/backup/backup_test.go",
         "core/internal/backup/restore_test.go", "core/cmd/trellisd/doctor_aux.go", "core/cmd/trellisd/doctor_aux_test.go", LEARN],
   accept=ACC("go"),
   steps=["Design: sections E3, E9 and 4.6 of " + AX0 + "; sections L8, 5.2 and 5.9 of " + AX13 + ".",
          "core/internal/backup/backup.go:80-81: a new backup writes the agent settings and state under auxiliary/config and auxiliary/state. core/internal/backup/restore.go:185-186 (not the files of the same names in core/cmd/trellisd): take the new names when the backup has them, else the old ones.",
          "Defaults when no flag and no variable is set. Windows: <ProgramData>\\Trellis\\auxconf (backup.go:143, doctor_aux.go:210) and \\auxstate (restore.go:271); the old default is used when it exists and the new one does not. Linux: from the rule of ax3 (backup.go:145, restore.go:273, doctor_aux.go:31 and :33), so a moved machine is backed up from its new folders. Functions take the system name, so both cases run in the tests.",
          "doctor: the settings file is auxiliary.toml, else aux.toml (doctor_aux.go:223, :231); with both, say that aux.toml is ignored.",
          "The manifest stays v 1."],
   test="backup_test.go TestBackupHasNoFolderCalledAux (red on main). restore_test.go TestRestoreOldNames (a guard, green before and after). TestWindowsDefaultsAreTheInstalledFolders and TestLinuxDefaultsFollowTheMove (red on main). doctor_aux_test.go: auxiliary.toml is read, aux.toml alone is still read (red on main for the first).",
   out="the backup key, what a backup holds, moving or renaming anything on disk, a new doctor check, the agent-side defaults (ax6)."),

 C(key="ax8", kind="build", who="t3-claude", pts=5, machine="ryzen", wave=4, after=["ax7"], go=GO150,
   title="v1.5.0 ax8: one command installs Kheira on a new Windows machine with the agent part running",
   owns=["packaging/get/install.ps1", "packaging/get/test-install.ps1", "scripts/test_install_service.py", "scripts/test_install_overlord.py", "scripts/test_install.py", LEARN],
   accept=PSACC + " && python3 -I scripts/test_install_service.py && python3 -I scripts/test_install_overlord.py && echo accept-ok",
   steps=["Design: sections 4.2 and 4.5 of " + AX0 + ". Everything docs/install/windows-agent-part.ps1 does today moves into install.ps1 (system install only), in the order of section 4.3 steps 7 to 9, while the service is still stopped.",
          "Get-AgentPartPlan: a pure function, what is on disk in, ordered steps out. The steps are thin functions: node.exe from the active slot (ask trellisd ctl slot-dir), the agent account (overlord with -Overlord, missioner with a join argument), the settings file only if missing, the folders auxconf\\agents, auxstate, logs, uiatmp, the two machine variables, the rights for the desktop user, the two starter files of section 4.2, the task TrellisAux only if missing.",
          "-DesktopUser <name>, default the user who runs the installer. Print the name used.",
          "Start the service, start the task, wait up to 2 minutes for 'aux-node ready' in the log. Not ready: end with an error and the last log lines. Then the setup link (overlord) or the wait for the link (minion), as today.",
          "-Uninstall also stops and removes the task TrellisAux and the starter files; -Check reports them when left.",
          "scripts/test_install.py checks words and the order of install.ps1: keep it green. " + PSBOTH],
   test="test-install.ps1: Get-AgentPartPlan for an empty machine lists every step in order and writes into a temp folder an aux-run.cmd that has 'ctl slot-dir --cmd' and %SLOTDIR% and no '\\aux\\%SLOT%' (red on main: no such function, and the installer makes no starter); an existing settings file keeps its hash; -Check on a folder with a left starter file reports it.",
   out="an existing machine's starter and the folder move (ax9); the install for one user without Administrator; install.sh."),

 C(key="ax9", kind="build", who="t3-claude", pts=5, machine="ryzen", wave=5, after=["ax8"], go=GO150,
   title="v1.5.0 ax9: the Windows installer upgrades an existing machine: settings and task kept, folder moved, a minion too",
   owns=["packaging/get/install.ps1", "packaging/get/test-install.ps1", "scripts/test_install.py", "scripts/test_install_service.py", LEARN],
   accept=PSACC + " && python3 -I scripts/test_install_service.py && echo accept-ok",
   steps=["Design: sections E7, 4.3 (the table, in that order) and 4.4 of " + AX0 + ".",
          "A machine that is already a minion (it has <state>\\fleetd\\pin.json): 'install.ps1 -From <dir>' with no join line upgrades it. Today that is a usage error (install.ps1:256), so no upgrade way moves the folder there. The checksum list of -From is trusted as with -Overlord; the pin, the invite, the key file and 'realm pin' are left alone. With no pin and no join line: today's usage error. core.toml: leave [fleet] alone (install.ps1:337 rewrites the table and drops hostname, heartbeat_s, control_url); in [pane] change only the browser path and hash.",
          "Stop the task TrellisAux and its cmd and node before the service; today install.ps1 does neither (lines 311-314). From here on, every error exit starts the service and the task again if they were there.",
          "Convert-Starter, text in and text out: the one line that runs aux-slot.mjs gets the core question in front (section 4.2); every '<DD>\\aux\\%SLOT%' becomes %SLOTDIR%; a marker line 'rem kheira-starter 2'. Every other line stays byte for byte. Two known shapes: the one docs/install/windows-agent-part.ps1 at tag v1.4.7 writes (its lines 59-70) and the hand-made one (three places, extra 'set' lines; the sample is in section E7). A file with the marker is left alone. Any other shape stops the installer before anything is changed. The old file is kept as aux-run.cmd.bak-<date>.",
          "Then, in this order: remove a kept core (trellisd.lkg) older than 1.5.0, with one printed line. Its version is asked from the file itself ('version', as trellisd.exe answers it; under a temp .exe name if Windows will not run it as named); the signature file can name another version. No answer counts as older. Then rename the old folder to the new one (the old name needs the \\\\?\\ form). Try for 10 seconds; if it cannot, keep the old name, print one plain line and go on. Both folders there: the new one is used; print one line that the old one is unused. Delete nothing else.",
          "The desktop user on an upgrade is the name already in aux-run.cmd unless -DesktopUser is given. An existing task is not registered again. " + PSBOTH],
   test="test-install.ps1: Convert-Starter on both shapes gives no '\\aux\\%SLOT%', one 'ctl slot-dir --cmd' line, and keeps 'set TRELLIS_PROTOTYPE_OPEN=1' (red on main: no such function); an unknown shape throws before any file is written; the folder step on temp folders: old only is moved, new only is untouched, a mover that fails leaves the old folder and the plan goes on; a kept core that answers 1.4.7 is removed, one that answers 1.5.0 is kept; -From with a pin and no join line plans an upgrade that writes no pin (red on main: exit 2); [fleet] hostname is kept.",
   out="any change in the core; Linux; a run on Ryzen or effibit01 (the orchestrator does that on Cheng's word)."),

 C(key="ax10", kind="build", who="t3-claude", pts=5, wave=5, after=["ax15"], go=GOLX,
   title="v1.5.0 ax10: the Linux agent script takes its paths and starter from the core; the package removes a kept old core",
   owns=["docs/install/linux-agent-part.sh", "docs/install/windows-agent-part.ps1", "scripts/regress-page-chat/remote.sh",
         "packaging/linux/postinst",
         "scripts/test_agent_part.py",                # NEW
         "scripts/test_postinst.py",                  # NEW
         LEARN],
   accept="python3 -I scripts/test_agent_part.py && python3 -I scripts/test_postinst.py && echo accept-ok",
   steps=["Design: sections L4, L5, 5.3 and 5.6 of " + AX13 + ".",
          "linux-agent-part.sh lines 26-28: no fixed path. Run 'trellisd ctl slot-dir --sh' and use what it prints for the slot (the node copy, line 35), the settings and the state (line 40). When the core gives no active slot: today's plain message, exit 1.",
          "A machine set up by hand can keep its state somewhere else (for example --aux-state /var/lib/trellis/aux-state). Before anything is written: read --aux-state and --aux-config from the starter the unit runs today (ExecStart of trellis-aux.service, or the unit line itself). Where one differs from the core's answer: when the core's folder is missing or empty, rename the old folder into place; when both hold files, stop with a plain line that names both and change nothing. Without this the agent would start on an empty state and the skills would stay behind. Compare the folders before lines 31-32 stop the units, so this stop leaves both running; rename only after both are stopped. A folder voice alone in the core's state folder does not count as files: move it into the old folder first.",
          "Lines 65-72: the starter is what 'trellisd ctl slot-dir --starter' prints, written beside the old file and renamed into place. The unit text does not change. The script makes no folder under a fixed name.",
          "packaging/linux/postinst, before it starts the unit (line 17): remove /opt/trellis/bin/trellisd.lkg and trellisd.lkg.sig.json, with one printed line when there was one. Why: a core older than 1.5.0 that trellis-boot could bring back knows only the old folder names, so Kheira does not move its folders while one is kept.",
          "So the tests run without root: the bin folder and a root prefix come from variables, unset in normal use, in both scripts.",
          "docs/install/windows-agent-part.ps1 becomes a short notice that ends with exit 0: not needed since 1.5.0, the installer does this. scripts/regress-page-chat/remote.sh:16: no fixed slot path; ask the machine for it."],
   test="scripts/test_agent_part.py (no root): runs the script in a temp root with a stand-in trellisd, node and systemctl that record their arguments. The stand-in prints new paths: the settings file lands under the new settings folder and the starter is the stand-in's text (red on main: the script reads /var/lib/trellis/aux/state.json and fails). It prints old paths: the old folders are used. An old starter with another --aux-state that holds a skill file: the file is at the core's state path afterwards and the other folder is gone; both hold files: non-zero exit, nothing changed, and the stand-in systemctl was never asked to stop. No active slot: exit 1. scripts/test_postinst.py: 'postinst configure' in a temp root, a stand-in systemctl first on PATH (never the real one), removes a kept core and prints the line; with none it prints nothing (red on main: the files stay).",
   out="install.sh; removing Kheira (--uninstall, --check: a later version); moving any folder (ax15); the starter text itself (ax15)."),

 C(key="ax17", kind="build", who="t3-claude", pts=4, wave=5, after=["ax5", "ax15"], go=GOBOTH,
   title="v1.5.0 ax17: the core renames aux.toml to auxiliary.toml when it is safe, and a container case proves the Linux move",
   owns=["core/internal/release/settingsfile.go",      # NEW
         "core/internal/release/settingsfile_test.go", # NEW
         "core/cmd/trellisd/main.go", "core/cmd/trellisd/doctor.go",
         "core/e2e/e2e009/move_test.go",              # NEW
         "core/e2e/e2e008/harness_test.go", "core/e2e/e2e009/rig_test.go",
         "docs/e2e009.md", LEARN],
   accept=F + " --filter @trellis/go test && (cd core && " + GO + " vet -tags \"$(bash ../scripts/go-tags.sh e2e privileged)\" ./e2e/e2e008/ ./e2e/e2e009/) && echo accept-ok",
   steps=["Design: sections L6, L9, L10, 5.8 and 5.9 of " + AX13 + ". Windows and Linux; the settings folder is the one the core's own defaults give (card ax5).",
          "One function: when <settings>/aux.toml exists and <settings>/auxiliary.toml does not, rename it. Only when the active agent part is 1.5.0 or newer and no trial is running (the slots state: current, its version, probation_until). Else do nothing. With both files present nothing is renamed. The help text at core/cmd/trellisd/doctor.go:72 says auxiliary.toml. One plain log line when a rename happened or failed; a failure changes nothing else.",
          "Call it at the start of trellisd serve, after the folder move of ax15, and right after a trial ends as 'promoted' (core/cmd/trellisd/main.go:600-606).",
          "On Windows the old name needs the \\\\?\\ form of the path to be opened for the rename; behind a small seam, so the Linux test covers the logic.",
          "move_test.go, with the build line of the other files there (e2e and privileged), using the rig's helpers without changing them: a container laid out as 1.4.7 does it (old folders, a skill file, a settings file and an aux.toml, the starter and unit of docs/install/linux-agent-part.sh at tag v1.4.7), then the core of this branch starts. Expect: no old path left, the skill and the settings file at the new paths with the same hashes, starter 2, the agent part running, the ledger event. A second run with a kept core whose signature says 1.4.7: nothing moves.",
          "In the rig files change two things, nothing else. (a) e2e008/harness_test.go:601 and e2e009/rig_test.go:111 read the state file of a fresh release root, under auxiliary since ax3: use release.SlotsDir(relRoot). (b) They write the old folders before trellis-boot first starts and make trellis-aux.service only later (harness_test.go:772 and :1018, rig_test.go:241-305 and :487); with no unit the mover renames the folders under them. Write that unit file, with its hand-made starter, before the first start, not enabled and not started; condition C3 then leaves them alone. In the containers the rigs keep the old names with their own starter, the proof that such a machine keeps working and is not moved. The gate cannot run a container: it compiles and vets the new file with the e2e tags. Say plainly in the handoff that the case was NOT RUN, and give the exact command for the orchestrator. Add the case to docs/e2e009.md."],
   test="settingsfile_test.go: active part 1.5.0 and no trial renames (red on main: no such code); a trial running does not; an active part 1.4.7 does not; both files present keeps both; no file is no error. move_test.go is vetted by the gate, and red before ax15 by reading: the mover does not exist. It is run by the orchestrator on the container lane, not by this card.",
   out="reading the file (ax5, ax6), moving a folder (ax15), backups already written, any other change in the rig files, any run on a real machine."),

 C(key="ax11", kind="build", who="t3-agy", pts=3, wave=6, after=["ax2", "ax9", "ax10", "ax16", "ax17"], go=GOLX,
   title="v1.5.0 ax11: the guides say one command on Windows, the new folder and file names, and the two test lists are files",
   owns=["docs/INSTALL-WINDOWS.md", "docs/INSTALL.md", "packaging/get/README.md", "docs/MANUAL.md",
         "docs/voice.md", "scripts/regress-page-chat/README.md", "docs/fleet-tail.md", "docs/minion-remote-access.md", "docs/traces.md",
         "docs/v1.5.0/windows-test-checklist.md",     # NEW
         "docs/v1.5.0/linux-test-checklist.md",       # NEW
         LEARN],
   accept="! grep -q 'within 10 minutes' docs/INSTALL-WINDOWS.md && ! grep -q 'windows-agent-part.ps1 -Agent' docs/INSTALL-WINDOWS.md && grep -q 'trellis/auxiliary' docs/INSTALL.md && grep -q 'trellis/auxiliary' docs/MANUAL.md && grep -q 'trellis/auxiliary' docs/voice.md && grep -q 'auxiliary.toml' docs/fleet-tail.md && grep -q 'auxiliary.toml' docs/minion-remote-access.md && grep -q 'auxiliary.toml' docs/traces.md && test -s docs/v1.5.0/windows-test-checklist.md && test -s docs/v1.5.0/linux-test-checklist.md && echo accept-ok",
   steps=["From " + AX0 + " sections 4.4 to 4.7 and " + AX13 + " sections 5.1, 5.6, 5.7, 5.9 and 5.12. Plain words; the owner reads these pages.",
          "INSTALL-WINDOWS.md: steps 3.3 and 3.4 become one, 5.3 and 5.4 become one; no 10 minutes; the problems table loses the two lines about the second script and gains the installer's new plain errors; removing Kheira no longer needs the two task lines.",
          "INSTALL.md, the upgrade. Windows: the installer moves the folder; the hand block for 'another Windows machine' (lines 162-174) becomes one line, install.ps1 -From <dir>. Linux: the same five lines, Kheira moves its folders by itself at the first start; a machine updated from the main machine keeps the old names until the update after 1.5.0; a machine whose starter was made by hand runs linux-agent-part.sh once.",
          "INSTALL.md, going back to 1.4.7, both marked 'not yet tried': Windows as ax0 4.4 G6 (run the 1.4.7 installer, restart the task TrellisAux, rename auxiliary.toml back to aux.toml, then delete the folder auxiliary), Linux as ax13 5.7 G8, with one line right after its step 1: mv /var/lib/trellis/auxiliary /var/lib/trellis/slots-1.5.0 (step 5 deletes that folder). Backup: a 1.5.0 backup restores in full only on 1.5.0 or later. The Linux voice folder (line 140).",
          "The new Linux paths in MANUAL.md:229 and voice.md:124. The settings file is auxiliary.toml in fleet-tail.md, minion-remote-access.md and traces.md, with one line each: a file called aux.toml is still read and is renamed by Kheira. scripts/regress-page-chat/README.md:69: the script asks the machine for the path; a core before 1.5.0 needs REGRESS_CLI_JS set.",
          "Two files with an empty result column: checklists W and R of ax0 4.7, and checklist L of ax13 5.12. State only what the merged code does: read install.ps1, postinst and the mover first and quote their messages exactly."],
   test="the gate line: the old two-step words are gone, the new folder and file names are in each guide, both checklist files exist. Red on main (the guide says 'within 10 minutes').",
   out="product code; docs/v1.5.0/README.md and the two designs; the version number in the guides (the release does that); docs/spec."),

 C(key="ax14", kind="build", who="t3-claude", pts=3, wave=6, after=["ax1"], go=GONAMES,
   title="v1.5.0 ax14: a skill, an op or a shared pack cannot take a name Windows keeps for itself (con, nul, prn, com1)",
   owns=[AP + "aux-sdk/src/winname.ts",               # NEW
         AP + "aux-sdk/src/winname.test.ts",          # NEW
         AP + "aux-sdk/src/index.ts",
         AP + "skills/src/skills.ts", AP + "skills/src/skills.test.ts", AP + "skills/src/ops.ts", AP + "skills/src/ops.test.ts",
         AP + "skills/src/spec.ts", AP + "skills/src/spec.test.ts",
         AP + "mission/src/learn/share_pack.ts", AP + "mission/src/learn/share_pack.test.ts", LEARN],
   accept=ACC("aux-sdk", "skills", "mission"),
   steps=["Design: sections L11 and 5.10 of " + AX13 + ". Why: these names become file and folder names, and a skill made on Linux travels to Windows machines.",
          "isWindowsReservedName(name) in @trellis/aux-sdk, exported from its index.ts: con, prn, aux, nul, com0-9, lpt0-9, the three raised digits, conin$, conout$, clock$; any letter case; the part before the first dot counts, spaces and dots at its end do not. The same list as core/internal/winname/winname.go (from ax4; before that policy.go:757-775); read it, do not change it.",
          "Refuse such a name on every system, with this line: '\"con\" cannot be used as a name: Windows keeps it for itself. Choose another.' Places: where a skill is made (skills/src/skills.ts:465), the op name (in serializeAppOp, skills/src/ops.ts:181, which only writers call; ops.ts:551 also runs on reading), the name in a skill's own file (skills/src/spec.ts:88), a shared pack that is accepted (mission/src/learn/share_pack.ts:455).",
          "Only where a new name is made. A skill or an op that already has such a name still loads, lists, runs and can be removed: do not put the check into a rule that also runs on reading. Say in the handoff, per place, how the two are told apart.",
          "Check the places section L11 marks NOT CHECKED (egress profile and pool names, provider names, vault names, app names, machine names, downloads, uploads). For each write in the handoff: refused now, safe by its fixed first part, or never a file name, with file:line. A place that needs a file outside your files is reported, not edited.",
          "Import the list by package name (@trellis/aux-sdk), never by a relative path across packages. The older copies in checkpoints/src/paths.ts and tools/src/workspace.ts stay as they are."],
   test="winname.test.ts: con, CON, con.txt, 'con ', nul, prn, aux, com1, lpt9, conin$ are reserved; console, auxiliary, com10, nulls, a-con are not. Then one red-then-green test per place: making a skill, an op and a skill file called con, and accepting a shared pack called con, is refused with the plain line (red on main: accepted); an existing skill folder called con still loads.",
   out="agent names (the core refuses them, ax4); renaming anything that exists; the settings file aux.toml (ax6, ax17); Windows tests on a machine."),

 C(key="ax21", kind="fix", who="t3-agy", pts=2, wave=7, after=["ax6", "ax14"], go=GONAMES,
   title="v1.5.0 ax21: an arriving skill, a shared workflow and a file in a skill cannot take a name Windows keeps",
   owns=[AP + "skills/src/adopt.ts", AP + "skills/src/adopt.test.ts", AP + "skills/src/skills.ts", AP + "skills/src/skills.test.ts",
         AP + "mission/src/plan/skills_sync.ts", AP + "mission/src/plan/skills_sync.test.ts", LEARN],
   accept=ACC("skills", "mission"),
   steps=["Card ax14 closed four places and reported three more, in files it did not own. Use the same functions: isWindowsReservedName and windowsReservedNameMessage from @trellis/aux-sdk. Add no second list.",
          "skills/src/adopt.ts, createSkillAdopter: an item whose skill does not exist here yet and has such a name is skipped, with that line as the logged reason, before the ledger entry and before anything is written. An update of a skill that already exists here under such a name still works.",
          "mission/src/plan/skills_sync.ts, checkWorkflowPackage (line 86): such a name is refused in the way its other checks refuse. If it also runs on packages that are already installed, say so with file:line and keep those working.",
          "skills/src/skills.ts, writeFile (line 578): a NEW file whose path has such a part (references/nul.md, scripts/con/x.py) is refused with the same line, naming that part. A file that already exists can still be changed. The files of an arriving new skill (adopt.ts) get the same check."],
   test="one red-then-green test per place, with the names con and nul.md (red on main: accepted); guards, green before and after: an existing skill called con is still updated by adopt, an existing file of that name can still be written, console.md is allowed.",
   out="renaming anything that exists, the four places of ax14, agent names (ax4), the core."),

 C(key="ax36", kind="fix", who="t3-claude", pts=4, machine="ryzen", wave=6, after=["ax9"], go=GO150,
   title="v1.5.0 ax36: on Windows only administrators can put files where Kheira's service and agent part read them",
   owns=["packaging/get/install.ps1", "packaging/get/test-install.ps1", "scripts/test_install.py", "scripts/test_install_service.py", LEARN],
   accept=PSACC + " && python3 -I scripts/test_install_service.py && echo accept-ok",
   steps=["Why (SEEN on a real machine, read only, 24 Dec 2026): C:\\ProgramData\\Trellis and its folder auxconf inherit 'Users: Write' from C:\\ProgramData. The task TrellisAux runs as SYSTEM out of that folder and reads its settings from auxconf, so any Windows user of the machine can add a file there (for example auxconf\\auxiliary.toml, which wins over aux.toml since ax6) and steer a program with full rights.",
          "First list every folder and file directly under the data folder, who writes it (the service, the agent part, an agent account, the desktop user) and the rights it gets today, from the code with file:line. The list goes in the handoff.",
          "System install and upgrade: the data folder itself and each folder that only the service, the agent part or an administrator writes gets SYSTEM and Administrators full, Users read and run, and no inherited write for Users. Folders an agent account or the desktop user must write (their homes and workspaces, uiatmp) keep exactly the rights they need. Where a folder already has tighter rights, leave it.",
          "Set the rights before a starter, settings file or task is written, and before the task is started. An owner who edits the settings by hand needs an Administrator editor afterwards: one printed line says so.",
          "A file that is already in these places and is not owned by SYSTEM, Administrators or TrustedInstaller is named in one plain warning; nothing is deleted.",
          "-Check reports a data folder that ordinary users can write to. The install for one user does not change.",
          "Uninstall without -Purge leaves config\\owner-keys.json, so -Check says 'leftover config' and exits 1 (review note of ax8, install.ps1:1046): remove that copy on uninstall. " + PSBOTH],
   test="test-install.ps1, a pure function for the wanted rights plus real folders under the temp folder on Windows: after the step Users cannot create a file in the data folder or in auxconf (red on main: they can), a folder for the desktop user still can be written by him, tighter rights are left alone; -Check names an open folder; an uninstall that keeps the state leaves nothing to report with owner-keys.json there (red on main). On Linux the parts that need Windows rights are skipped and say so.",
   out="any run against the installed Kheira on Ryzen (no installer, no change of its rights), Linux, the rights of C:\\ProgramData itself."),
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
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"], "tier: " + tier(c)] + ([f"machine: {c['machine']}"] if c.get("machine") else [])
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
