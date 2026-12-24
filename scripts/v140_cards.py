"""Kheira v1.4.0 cards: computer use for native apps in the canvas (plan only; nothing is created by this file's dry run).

Design: docs/v1.4.0/cu0-computer-use-design.md (ChiefEngineer, card t_2d780341, 20 Dec 2026): sections 3-12 feed the cards, section 11b holds
Cheng's eight answers (20 Dec 2026), section 13 the card table this script implements. Same structure as scripts/v132_cards.py: tier/lane rules,
PENDING lane rule, owns, after chains, a GO constant quoting the owner, at most 3 factory cards per wave, body cap 6500, every body parsed by fctl
run_card, title prefix 'v1.4.0 ' and <= 118 chars. Wave numbers 1-14 are v1.4.0's own (v1.3.2 has waves 1-21; the card ledger is a different file).

Kinds: diagnosis (reproduce on Ryzen / measure, findings in docs/v1.4.0, NO product file), design (chiefengineer, reviewed by Reach), fix, build.
Lanes: factory (t3-claude / t3-agy) at most 3 cards per wave; chiefengineer (design) is not a factory job. LIVE lane: cards that touch Ryzen's
desktop run one at a time, chained by `after` (cu1 -> cu2 -> cu12a -> cu12b -> cu12c -> cu12d -> cu12e -> cu17a -> cu15). cu15 (Cua Driver side-by-side spike) is HELD: a decision
card, created only on --release=cu15 after the orchestrator reports the condition (see its hold text); the orchestrator, never a builder, installs.
DRY RUN by default; nothing is created unless --create is given, and never a held card unless --release=key names it.
Usage: python3 scripts/v140_cards.py [--wave=N] [--only=k,k] [--md] [--body=key]     dry run (checks + table)
       python3 scripts/v140_cards.py --write-hold                                   write docs/v1.4.0/hold-create.txt
       python3 scripts/v140_cards.py --create --wave=N [--release=k,k]              create ONE wave (orchestrator only)
"""
import fnmatch, json, os, re, subprocess, sys

REPO = "/home/ngom/fleet-workspaces/trellis-harness/trellis"
CARDS_TXT = "/home/ngom/trellis-demo/.deploy/1.4.0/cards.txt"  # own file; never the 1.2.0 one (v132_cards.py)
HOLD_TXT = os.path.join(REPO, "docs/v1.4.0/hold-create.txt")
ARGS = list(sys.argv[1:])
CREATE = "--create" in ARGS
P = "aux/packages"
AT, AR, MI, MS = f"{P}/tools/src/", f"{P}/agent-runtime/src/", f"{P}/mission/src/", f"{P}/mission/static/"
AN, PD, CTX = f"{P}/aux-node/src/", f"{P}/pane/src/desktop/", f"{P}/context/src/"
LEARN = ".trail/learnings/**"
D = "docs/v1.4.0/"
DESIGN = D + "cu0-computer-use-design.md"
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


# ---- the owner's decisions (Cheng, 20 Dec 2026; verbatim answers to the eight design questions of section 11) -----------------------------
Q = {
    1: "Q1 (build our own computer use on the existing Kheira helper, not DSH MCP, not Cua Driver?): 'Yes'.",
    2: "Q2 (may a later card install Cua Driver on Ryzen for a side-by-side spike, one exe in a scratch folder, removed after?): 'Yes' "
       "(Ryzen only; INSTALL ONLY ON ORCHESTRATOR REPORT, never by a builder).",
    3: "Q3 (the one real app for the regression: Excel else Paint?): 'Google earth and excel' = BOTH real apps are Google Earth and Microsoft "
       "Excel; this replaces 'Excel else Paint'; tests on Ryzen only; if either app is not installed on Ryzen the card STOPS and reports, "
       "a builder installs nothing.",
    4: "Q4 (refuse password managers and banking apps by a fixed list?): 'No' (no fixed ban list; per-app approval and sensitive-act asks only).",
    5: "Q5 (leave PTC/code mode out of v1.4.0?): 'No' = PTC (code mode: the model writes a short program that runs several computer-use actions) "
       "IS IN v1.4.0; the orchestrator read 'No' literally and will confirm with Cheng; a sensitive act is never batched inside a program "
       "(the program stops and asks before Delete/Buy/Send/Save/Upload).",
    6: "Q6 (may the Ryzen live check lock and unlock the screen with you present, one run about 2 minutes?): 'Yes'.",
    7: "Q7 (add a DeepSeek provider preset to Welcome?): 'No' (no DeepSeek preset; use Nous if it lists deepseek-v4.1-flash-1214, else OpenRouter).",
    8: "Q8 (offer foreground/system input at all?): 'Yes' (off by default, one yes per mission per app).",
}
OWNER_GO = "OWNER DECISION (Cheng, 20 Dec 2026, his answers to the eight design questions, design section 11b). Applied here: "
GO140 = OWNER_GO + " ".join(Q[i] for i in sorted(Q))  # all eight, in full; cards quote only the answers that touch them (go(...))


def go(*qs):
    return OWNER_GO + " ".join(Q[i] for i in qs)


# cu16 (Cheng 20 Dec 2026, after the v1.3.6 Ryzen test: Kheira could not read a picture link, 'the vision service says the model it needs is not available (404)')
GO160 = (OWNER_GO.replace("his answers to the eight design questions, design section 11b", "verbatim, on pictures") +
         "'Set all the current models and future models are picture enable,  so no need to have the gate to stop it'. Also Cheng 20 Dec: "
         "'Opus 5.5 is picture capable'. Applied here: no model is refused a picture for lacking 'image'; approvals and the owner's model setting stay.")

# cu17 (Cheng 20 Dec 2026, after the v1.4.0 full test on Ryzen: Kheira, plain Claude Opus 5.5, still could not read a picture link)
GO170 = (OWNER_GO.replace("his answers to the eight design questions, design section 11b", "verbatim, on the Claude picture read") +
         "'As for the claude pic read, create a card to troubleshoot without building.' Applied here: diagnose only, NO product change; the "
         "fix, if any, is a separate card the owner approves. Also Cheng 20 Dec: 'Opus 5.5 is picture capable' (the model stays plain "
         "claude-opus-5-5; no model setting is changed).")
# cu17a (Cheng 21 Dec 2026, after the cu17 diagnosis: one model selection, used everywhere, no fallback)
GO170A = ("OWNER DECISION (Cheng, 21 Dec 2026, verbatim; approved 'Yes, build cu17a as revised'). 'It should be based on model selection. Once a model is selected, it will global \
throughout the app else future model selections will failed. Do it properly and stop fixing without thinking the overall design. There should not be a fallback and reselection of model.' \
Also: 'The list should be from the providers.' = ONE selection, ONE path, NO fallback.")
# cu17b (Cheng 21 Dec 2026: he chose Option A of docs/v1.4.0/cu17a-claude-model-list.md, 'Options for Cheng')
GO170B = ("OWNER DECISION (Cheng, 21 Dec 2026, verbatim). Chose 'Option A' (the Claude model list comes from Claude Code itself through the bridge) of the cu17a diagnosis. \
Earlier: 'The list should be from the providers and not something outisde the providers which will failed when the app call the provider.' \
Applied: NO hand-written Claude model name; if Claude Code cannot answer, Welcome says so plainly and shows NO list (never pinned names: a fallback); \
ONE path (the bridge starts Claude from the Kheira service); a saved model missing from the live list is KEPT and Welcome says so, never switched by itself; the owner chooses again (Cheng accepted that it asks).")
# cu18 (Cheng 21 Dec 2026: Claude was answering through Kheira on 19 Dec and is now refused)
GO180 = ("OWNER DECISION (Cheng, 21 Dec 2026, verbatim). 'Yes why is it not working now for the claude subscription. Hazi. It use to work'. \
Applied: diagnose only, NO product change; the fix, if any, is a separate card the owner approves.")
# cu19 (Cheng 21 Dec 2026, on cu18's finding: Claude refuses Kheira's tools; Hermes passes with the same login)
GO190 = ("OWNER DECISION (Cheng, 21 Dec 2026, verbatim). 'Check the hermes directsdk which was the first design i ask you to follow' and 'If claude refuse third party tools then how does hermes do it.' \
Standing rule, 6 Dec 2026: 'Instead of reinventing the codes. I specifically ask that the harness take reference and codes from hermes and pi.' \
Applied: PORT what Hermes does (mcp__ tool names, mapped back); no other design; no model change, fallback or retry.")
# cu19b (Cheng 21 Dec 2026: the Claude card goes to agy; the same 21 Dec question that opened cu18)
GO190B = ("OWNER DECISION (Cheng, 21 Dec 2026, verbatim). 'Give the task to agy not claude'. And on the Claude refusal: 'Yes why is it not working now for the claude subscription. Hazi. It use to work'. \
Applied: this card is built by agy (t3-agy); it only says the real reason and keeps the raw refusal in the log; it changes no tool name and no tool offered.")
# cu12c (Cheng 20 Dec 2026, the test he asked for; the first live run on Ryzen showed the harness never gets a mission past draft)
GO12C = (OWNER_GO.replace("his answers to the eight design questions, design section 11b", "verbatim, on the computer use test") +
         "'Afterward do the test on computer use with deekseek v4.1 flash 1214 and compare the performance with opus5.5. Which is better.' "
         "Applied here: the harness must really run a model first; this card fixes the harness only and proves it with ONE "
         "request on Ryzen, claude-opus-5-5 (the node already runs it; no model or setting is changed).")
# cu12d (same owner request as cu12c: the Earth and Excel half of the test could only be self-tested, never run)
GO12D = (OWNER_GO.replace("his answers to the eight design questions, design section 11b", "verbatim, on the computer use test") +
         "'Afterward do the test on computer use with deekseek v4.1 flash 1214 and compare the performance with opus5.5. Which is better.' "
         "Applied here: the Earth and Excel requests must run live first; this card adds the way and proves it with ONE Earth request on Ryzen, "
         "claude-opus-5-5 (no model or setting changed).")
# cu12e (same owner request: the first live runs showed a mission can never open a desktop app on Ryzen; the proven path is the Overlord chat)
GO12E = (OWNER_GO.replace("his answers to the eight design questions, design section 11b", "verbatim, on the computer use test") +
         "'Afterward do the test on computer use with deekseek v4.1 flash 1214 and compare the performance with opus5.5. Which is better.' "
         "Applied here: the requests must really run first; the harness now does what the owner does (open the app, ask the Overlord chat), "
         "proved with ONE Notepad request on Ryzen, claude-opus-5-5 (no model or setting changed).")
# cu20 (Cheng 21 Dec 2026, after the first full test on DeepSeek 1214: the desktop test measured no model at all)
GO200 = ("OWNER DECISION (Cheng, 21 Dec 2026, verbatim). 'Again i have issues with the approach was it not working in the past versions before the model issues. Now it completely not working. "
         "Need to scan and analyse properly and don't jump to solution. I need to know why it not working now and what has changed.' Then 'Yes' to one diagnosis card. "
         "Applied: diagnose only, NO product change and NO test change; the fix, if any, is a separate card the owner approves.")
# cu21-cu26 (Cheng 21 Dec 2026, after the cu20 diagnosis: 'All' = A, B1, B2, B3; force close before any run; chiefengineer review vs Hermes)
FORCE = "'Before any run can you force close all the apps you going to open' (the run force-closes Notepad, Calculator, Excel, Google Earth Pro and Paint on Ryzen first; unsaved text is discarded, never saved). "
GO21 = ("OWNER DECISION (Cheng, 21 Dec 2026, verbatim). On the cu20 findings (docs/v1.4.0/cu20-desktop-open-close-diagnose.md, Fix card proposal) he answered 'All' (A, B1, B2, B3). Also: " + FORCE +
        "Applied here: test files only, NO Kheira product file, NO install; the test must reach a model.")
GO22 = ("OWNER DECISION (Cheng, 21 Dec 2026, verbatim). On the cu20 findings he answered 'All' (cards A, B1, B2, B3). Applied here: B2, a second open of a one-copy app reuses its window; "
        "needs a Ryzen install later, only on his yes.")
GO23 = ("OWNER DECISION (Cheng, 21 Dec 2026, verbatim). On the cu20 findings he answered 'All' (cards A, B1, B2, B3). Applied here: B3, Paint opens; needs a Ryzen install later, only on his yes.")
GO24 = ("OWNER DECISION (Cheng, 21 Dec 2026, verbatim). On the cu20 findings he answered 'All' (cards A, B1, B2, B3). Applied here: B1 part 1 of 2 (B1 was 8 points; split at the 5-point cap). "
        "ORCHESTRATOR DECISION, not asked: when an app asks to save, Kheira never clicks Save or Don't save; it reports 'asks to save' and leaves the window open. He may change this.")
GO25 = ("OWNER DECISION (Cheng, 21 Dec 2026, verbatim). On the cu20 findings he answered 'All' (cards A, B1, B2, B3). Applied here: B1 part 2 of 2, close-app works for a desktop window Kheira opened; "
        "needs a Ryzen install later, only on his yes.")
GO26 = ("OWNER DECISION (Cheng, 21 Dec 2026, verbatim). 'Separately can get chiefengineer to review the codes versa the computer use code' and 'Why is it work for hermes and not for kheira'. "
        "Applied: a design review by chiefengineer, reviewed by Reach; read-only, no product change; Hermes's computer_use is cua-driver based (tools/computer_use/), Kheira's is its own build (cu0 design, Cheng Q1).")
GO27 = ("OWNER DECISION (Cheng, 21 Dec 2026, verbatim). 'Why is it work for hermes and not for kheira' and, on the cu26 review's two options (cu27 and cu15), 'Both'. "
        "Applied: option A of " + D + "cu26-hermes-vs-kheira-computer-use.md, take Hermes's exact window target and next-step verdict; no Cua Driver here (that is cu15).")
GO28 = ("OWNER DECISION (Cheng, 22 Dec 2026, verbatim). 'For the computer use test instead of paint, can use blender. Check if blender is installed in ryzen. Also update the version of blender to the latest.' then 'That my issue we cant move far from it test, the unit tests are not well spec n don't capture basic stuff, like full path n name'. "
        "Applied: diagnose first (owner rule 14 Dec: no fix card until the cause is reproduced), and write the missing live checklist: every way an owner names a program.")
GO29 = ("OWNER DECISION (Cheng, 22 Dec 2026, verbatim). 'That my issue we cant move far from it test, the unit tests are not well spec n don't capture basic stuff, like full path n name'. Applied: fix what cu28 proved (full path with spaces, stale Start list, exe names, Store stub window), tests first from the cu28 checklist.")
GO31 = ("OWNER DECISION (Cheng, 22 Dec 2026, verbatim). 'the unit tests are not well spec n don't capture basic stuff, like full path n name'. Applied: the live test gets one row per way a program is named, so a gap shows up in the test and not in the owner's hands.")
GO32 = ("OWNER DECISION (Cheng, 22 Dec 2026, verbatim). 'Why don't you try to run the full one on the 1.4.3 and if need new fixes beside the ones building to add to 1.4.4'. Applied: the full test on 1.4.3 ran; four failures repeat across runs, so each is diagnosed first from the saved runs (owner rule 14 Dec: no fix card until the cause is reproduced with evidence).")
GO36 = ("OWNER DECISION (Cheng, 22 Dec 2026, verbatim). 'Yes go ahead', answering the orchestrator's question: 'Start a factory card to find the causes of the Paint, Excel save and Google Earth failures. No fixes until the causes are proven.'")
GO37 = ("OWNER DECISION (Cheng, 22 Dec 2026, verbatim). 'Yes to 1 & 2', answering: 1 'Fix the test so a pass means the job was done?' (Paint no longer stops the set, Notepad only uses a new, empty tab) and 2 'Let the test save into its own temporary folder on Ryzen?'. NOT asked and NOT given: a yes to Enter or to real mouse and keyboard in Google Earth; those asks stay denied.")
GO38 = ("OWNER DECISION (Cheng, 22 Dec 2026, verbatim). 'All selected model need to have full desktop control in kheira else every new model we need to rebuild. Yes to open saving as window. Similar to all occasions as well. Remove all the restrictions'. Applied: cu38 gives every selected model full desktop control; cu39 lets the desktop test say yes to every ask. NOT applied: Kheira's own approval questions to the owner stay as they are; whether he wants those removed is being asked.")
GO40 = ("OWNER DECISION (Cheng, 22 Dec 2026, verbatim). 'Yes when i using there is no need to ask for permission.', answering the orchestrator's question: 'when you use Kheira yourself, should it also stop asking before things like saving a file or using your real mouse?' (the orchestrator had recommended keeping the questions and said a wrong click or save would then go through with no chance to stop it). Applied to desktop control only. NOT asked and NOT given: terminal commands, web pages, trust modes, password fields.")
GO42 = ("OWNER REQUEST (Cheng, 22 Dec 2026, verbatim). 'I keep seeing kheira overload \"connecting.. Kheira slow to reapond\" on a remote mobile login. Do a scan and check the codes as well.'")
BRIEF = ("Kheira v1.4.0 (Cheng 20 Dec: 'focus on computer use to run native apps in the canvas'; install only when he says). Find code with "
         "Trail first (trail ask / callers / skeleton, as shell commands). Tests first. Add a Trail learning with `trail note` (decided / "
         "ruled out / watch out, naming file:line) and stage .trail/learnings in the same commit. No deploy, no install, no push. Commit after "
         "each step. If the work needs a file outside owns, stop and say so in the handoff.")
RULES = ("v1.4.0 RULES (every card). Owner rule 14 Dec: never guess a fix. Say in the handoff, line by line, what is VERIFIED (a run, a log "
         "line, a real response, a test) and what is a guess. Owner rule 12 Dec: every fix ships a test that fails before and passes after; "
         "quote both runs. Plain words in every text the owner sees. The design is " + DESIGN + " (section 13 row = this key; section 11b = "
         "the owner's answers); if this body and the design differ, this body wins and you say so.")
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


APPS = ("Notepad, Calculator, Google Earth (the real Google Earth Pro desktop app) and Microsoft Excel")
CARDS = [
 # ------------------------------------------------------------------ wave 1
 C(key="cu1", kind="diagnosis", who="t3-claude", pts=3, wave=1, tier="normal", live=True, go=go(3, 7),
   title="v1.4.0 cu1: diagnose Ryzen desktop baseline, the 'no screenshot bytes' error, Earth/Excel present, Nous 1214",
   owns=[D + "cu1-diagnose.md", D + "cu1/**", LEARN],
   accept=DOCACC(D + "cu1-diagnose.md"),
   steps=["Why. Design sections 2 and 3.1: whether Kheira's desktop helper runs on Ryzen, and the facts the later cards rely on, are UNVERIFIED. "
          "Everything here is read-only on Ryzen or a throwaway scratch folder; Kheira's install is not touched. " +
          TR("trail ask 'desktop helper started in the owner session TRELLIS_UIA_USER'", "trail skeleton aux/packages/pane/src/desktop/node.ts",
             "trail ask 'no screenshot bytes pane controller'"),
          "Q1 'no screenshot bytes'. The message 'this node's pane controller does not return screenshot bytes yet' is thrown at "
          "aux/packages/agent-runtime/src/loop.ts ~L340 when pane.act screenshot answers no bytes. Find which pane source answers that way on "
          "Kheira 1.3.x (a desktop window, an add-on tab, a minion pane) from code and from the Ryzen logs (read only); say which source and why.",
          "Q2 Ryzen desktop baseline: is TRELLIS_UIA_USER set in the aux launcher; does the helper start in the owner's session; does Open app "
          "Notepad work end to end (the R75 spike method, scratch only); does an app the helper started with Start-Process die when the helper "
          "stops (run it 3 times, say yes/no/how often); PrintWindow milliseconds per frame, 20 frames each, for Notepad, Calculator, Google "
          "Earth and Excel (median and worst).",
          "Q3 apps present (Cheng Q3: both Google Earth and Excel are the real apps): read-only list of installed programs and Start-menu "
          "entries on Ryzen. Write INSTALLED or NOT INSTALLED for each of Google Earth and Microsoft Excel with the evidence line (path or "
          "package name). If one is missing, say so at the top of the findings file and in the handoff: the orchestrator tells Cheng. NEVER "
          "install anything.",
          "Q4 models: GET Nous /v1/models with the key Ryzen already has (read only, no key printed) and say whether it lists "
          "deepseek/deepseek-v4.1-flash-1214; if not, check OpenRouter's public list. Cheng Q7: no DeepSeek preset; Nous if it lists 1214, "
          "else OpenRouter.",
          "Write " + D + "cu1-diagnose.md. In '## Cards' say what changes in cu2, cu6a, cu7, cu13, cu9 (frame rate) and cu12a/cu12b if an app is "
          "missing; resize or reroute only with the evidence line."],
   test="none (diagnosis); each question answered with quoted lines and times",
   out="any product change; installing any app; Kheira's service; effibit01."),
 C(key="cu3", kind="fix", who="t3-claude", pts=3, wave=1, tier="normal", go=go(4),
   title="v1.4.0 cu3: a Windows desktop act on Delete/Buy/Send/Save/Upload always asks, never batched",
   owns=[PD + "driver.ts", PD + "driver.test.ts", PD + "fake.ts", LEARN],
   accept=ACC("pane"),
   steps=["Why (design 6.1, VERIFIED by reading). pane/src/desktop/driver.ts ~L246 builds every desktop act as irreversible:false, "
          "irreversible_class:'none', so a UIA invoke on a control named Delete or Send skips the always-ask that K64 sf1/sf2 gave web panes; "
          "learned ops (~L153) the same. " + TR("trail callers classifyAction", "trail callers isSensitiveAct",
             "trail skeleton aux/packages/pane/src/driver/safety.ts", "trail skeleton aux/packages/pane/src/desktop/driver.ts"),
          "Tests first, red on main (quote the run, through ryzen-test.sh pane): driver.test.ts with the fake layer: (a) invoke on a Button "
          "named Delete / Buy / Send / Save / Upload ASKS in Apprentice, Operator and Supervisor mode, one ask per act; (b) the same for a "
          "learned op whose steps name such a control; (c) a plain control (OK, Next) behaves as today; (d) an act whose node has no name and "
          "no AutomationId (cannot be named) asks too (fail closed).",
          "Fix: run the node's ControlType + Name + AutomationId through the pane classifier (classifyAction / isSensitiveAct, "
          "pane/src/driver/safety.ts; import it, do not copy it) and set irreversible and irreversible_class from the answer. Keys follow in "
          "cu6a/cu7; here only UIA verbs.",
          "Batch rule (needed by v1.4.0's code mode, cu14b): the act request takes an optional batched:true. A sensitive act with batched:true "
          "sends NOTHING and asks nothing: it answers code 'sensitive_batched' with the control's plain name, so a program stops there. Test it.",
          "Gate (repeat bug class: a desktop act that skips the sensitive check): one table-driven test over every word the classifier lists, "
          "each must reach the ask. Fake layer changes (fake.ts) are yours if the tests need them."],
   test="driver.test.ts: Delete/Buy/Send/Save/Upload desktop acts and ops ask in every trust mode, one per act (red on main); batched sensitive act answers sensitive_batched and sends nothing",
   out="pointer and keyboard verbs (cu6a); the tool schema (cu7); the consent store (cu8); the web classifier itself."),
 C(key="cu5", kind="build", who="t3-claude", pts=4, wave=1, tier="normal", go=go(1, 7),
   title="v1.4.0 cu5: models.toml gets image + computer_use flags; model table knows 1214; hint when a model lacks it",
   owns=[AR + "types.ts", AR + "types.test.ts", AR + "model_table.ts", AR + "model_table.test.ts", MI + "welcome/welcome.ts",
         MI + "welcome/welcome.test.ts", MS + "welcome.mjs", MS + "welcome.test.mjs", LEARN],
   accept=ACC("agent-runtime", "mission"),
   steps=["Why (design 5). DeepSeek-V4.1-Flash-1214 and later are the models trained for computer use (VERIFIED read of DeepSeek's guide); "
          "OpenRouter lists deepseek/deepseek-v4.1-flash-1214 with input text+image. Today Welcome writes capabilities = [text, tools"
          "(, reasoning)] only (welcome.ts ~L238), so the model never takes pictures. " + TR("trail ask 'models.toml capabilities image'",
             "trail callers toPiModel", "trail skeleton aux/packages/agent-runtime/src/model_table.ts"),
          "Tests first (red on main). model_table.test.ts: lookup says the ids deepseek/deepseek-v4.1-flash-1214 and deepseek-flash (and any "
          "later 1214+ dated id) are computer-use trained and take images; deepseek-v4-flash-0731 and v4-pro are not. types.test.ts: capabilities "
          "may hold 'computer_use'; toPiModel's input includes image when 'image' is there (exists) and the flag is carried to the catalog "
          "entry. welcome.test.ts: when the OWNER picks a model the table knows as computer-use trained (or the provider's live list says image "
          "input) the section is written with capabilities text, tools, reasoning, image, computer_use; for any other pick it is written "
          "exactly as today; an existing entry is never rewritten.",
          "Build: the flags and the lookup. Add ONE hint line to Setup/Welcome when the chosen model lacks computer_use: 'This model is not trained "
          "for computer use (DeepSeek V4.1 Flash 1214 is)'. Kheira never switches the owner's model and never rewrites his entries.",
          "Cheng Q7: do NOT add a DeepSeek provider preset: mission/src/welcome/providers.ts is not in owns and stays as it is. Nous preset "
          "model list unchanged; the route (Nous if it lists 1214, else OpenRouter) is the owner's choice at Setup, not code.",
          "Behind the flag: a model without computer_use keeps today's text-only rungs exactly (pictures through vision_analyze)."],
   test="model_table, types and welcome tests: flags written only on the owner's pick of a 1214+ model; others unchanged (red on main); the hint line",
   out="providers.ts and any DeepSeek preset (Cheng Q7); switching the owner's model; the tool surface (cu7); picture handling (cu4)."),
 C(key="cu8d", kind="design", who="chiefengineer", pts=2, wave=1, tier="normal", go=go(4, 8),
   title="v1.4.0 cu8d design: where the allowed-apps list (with Ask again) lives: page, route, wiring, exact owns",
   owns=[D + "cu8d-allowed-apps-list.md", LEARN],
   accept=DOCACC(D + "cu8d-allowed-apps-list.md"),
   steps=["Why. Design 6.2 says 'Always allow' decisions are listed in Setup with 'Ask again' (and a foreground yes is separate). cu8 builds the "
          "consent store and the ask; nobody has yet found the page, the web route and the aux-node wiring that would show and edit that list, "
          "so its build card cannot be written without guessed owns. " + TR("trail ask 'settings page node setting route'",
             "trail ask 'team page settings read write'", "trail callers wireTrustOverlord"),
          "Answer from the code: which existing page (team.html/mjs, mission-setup, welcome, another) shows per-machine settings that live "
          "on a node; how a page reaches a node's file (the route in mission/src/web, the overlord/minion path in aux-node); what a list of "
          "'apps Kheira may use' with Ask again needs on each hop; which tests pin the neighbours.",
          "Options with cost: (a) a card on the team page; (b) a section of the mission chat only (words: 'stop allowing Notepad'); (c) both. "
          "Recommend one. Cheng Q4: no fixed ban list, so the list is only what the owner allowed, never a list of refused apps.",
          "'## Cards': ONE build card written in the form of scripts/v140_cards.py (key cu8e, tier, pts, after cu8) with exact owns from "
          "git ls-files and its accept; the orchestrator adds it to wave 6 or 7."],
   test="none (design); the doc's '## Cards' holds the cu8e card with exact owns",
   out="any product code; the consent store itself (cu8)."),
 # ------------------------------------------------------------------ wave 2
 C(key="cu2", kind="diagnosis", who="t3-claude", pts=3, wave=2, tier="complex", live=True, after=["cu1"], go=go(3, 8),
   title="v1.4.0 cu2: spike background clicks, typing, scroll and SendInput on Notepad, Calculator, Google Earth, Excel",
   owns=[D + "cu2-input-spike.md", D + "cu2/**", LEARN],
   accept=DOCACC(D + "cu2-input-spike.md"),
   steps=["Why (design 4, UNVERIFIED). The input ladder is level 4 UIA pattern, 3 PostMessage to the child window, 2 bring to front, 1 SendInput. "
          "DSH's README says background keyboard misses UWP apps and background mouse misses WPF/WinUI/UWP; nobody has measured it for our helper. "
          "Calculator is UWP. Read " + D + "cu1-diagnose.md (merged) first: it says whether the helper runs, which apps are installed and how "
          "fast frames are. " + TR("trail skeleton aux/packages/pane/src/desktop/helper/uia-helper.ps1", "trail ask 'uia helper PrintWindow shot'"),
          "Write the spike as scratch PowerShell/C# (Add-Type) under " + D + "cu2/ ONLY (it is never merged into product code; the docs folder is "
          "its home) and run it in the owner's session the R75 way. For " + APPS + ": click, double-click, right-click at a point and at an element "
          "centre; type a short text; send keys (ctrl+a, Enter); scroll; drag. Routes: UIA pattern (level 4), WM_LBUTTONDOWN/UP, WM_CHAR, WM_KEYDOWN, "
          "WM_MOUSEWHEEL to the child HWND under the point (level 3), SetForegroundWindow (level 2), SendInput (level 1).",
          "Per app x action x route record DELIVERED (the app visibly did it, proven by a UIA read or a picture, not by the call returning) or "
          "REFUSED with the exact reason (code, GetLastError). Include: does a click reach Google Earth's 3D view (OpenGL) in the background; does "
          "Excel take typed text in a cell and a drag-select; does Calculator need level 4 or 1. Also the quiet-input check (GetLastInputInfo) and a "
          "check of the input desktop (locked / secure) without locking anything.",
          "Cheng Q3: if Google Earth or Excel is NOT INSTALLED (per cu1), mark it so, finish the other apps, and say at the top of the findings that "
          "the orchestrator must tell Cheng; install nothing. Cheng Q2: this table decides whether the held card cu15 (Cua Driver side by side) is "
          "released: say plainly which app/action our background routes cannot deliver. SendInput moves the real mouse: only when the orchestrator "
          "says Cheng is away.",
          "Write " + D + "cu2-input-spike.md with the table. In '## Cards' say how cu6a/cu6b/cu7 change (which levels each app really needs)."],
   test="none (spike); the table of delivered/refused per app x action x route, each with its evidence line",
   out="product code; installing any app or tool (Cua Driver is cu15, held); locking the screen; effibit01."),
 C(key="cu4", kind="build", who="t3-claude", pts=5, wave=2, after=["cu1"], go=go(1),
   title="v1.4.0 cu4: the model sees pictures: tool results may carry one image; only the newest picture per window stays",
   owns=[AT + "registry.ts", AT + "registry.test.ts", CTX + "prune.ts", CTX + "prune.test.ts", LEARN],
   accept=ACC("tools", "context"),
   steps=["Why (design 2, 5; VERIFIED by reading). tools/src/registry.ts ~L383 builds every tool result as text only, and vision_analyze sends a "
          "picture to a side model, so the main model never sees a window. pi-ai 1.5.2 already moves an image in a tool result into a follow-up user "
          "message for chat-completions providers (openai-completions.js L1059-1110), so only Kheira's registry and the context pruner need work. "
          "Read " + D + "cu1-diagnose.md (merged): its answer on 'no screenshot bytes'. " + TR("trail skeleton aux/packages/tools/src/registry.ts",
             "trail callers capText", "trail skeleton aux/packages/context/src/prune.ts"),
          "Tests first (red on main). registry.test.ts: a tool may return one image part (base64, JPEG/PNG, width capped at 1280 and bytes capped like "
          "the vision tool's VISION_MAX_IMAGE_BYTES); for an agent whose model has image capability the result carries the image, for any other "
          "model the image is dropped and one text line says 'picture not shown: this model takes text only'; the image never goes into the text "
          "cut/blob path. prune.test.ts: only the NEWEST picture of each window/pane stays in the context; older ones become one text line "
          "'[picture of <window> at <time> dropped]'; the ledger keeps the sha256, never the bytes (as the web path does).",
          "Build the smallest passthrough. How the registry learns the agent's model takes images: use what ToolContext (registry.ts L58) already "
          "offers or add one optional field; if the answer needs a file outside owns (loop.ts, types), STOP and say which.",
          "Prove through the real path: one test that runs a tool returning an image through registry.runTool and the pruner and checks the next "
          "model request holds exactly one image."],
   test="registry.test.ts and prune.test.ts: image passthrough for image-capable models only; one newest picture per window; older ones a text line (red on main)",
   out="the desktop tools (cu7); the model flags (cu5); vision_analyze; any picture of a web pane."),
 C(key="cu13", kind="build", who="t3-agy", pts=2, wave=2, after=["cu1"], go=go(1),
   title="v1.4.0 cu13: the desktop helper starts for the signed-in console user found at run time (env value as fallback)",
   owns=[PD + "node.ts", PD + "node.test.ts", LEARN],
   accept=ACC("pane"),
   steps=["Why (design 3.1). A node whose TRELLIS_UIA_USER is unset has no desktop at all (CHANGELOG notes it as a manual install step). The helper "
          "must start for the user signed in at the console. Read " + D + "cu1-diagnose.md (merged) for what Ryzen does today. " +
          TR("trail callers helperMode", "trail skeleton aux/packages/pane/src/desktop/node.ts"),
          "Tests first (red on main), node.test.ts: with TRELLIS_UIA_USER unset, helperMode asks an injected 'console user' lookup and returns the "
          "task mode for that user; with it set the env value wins only if the console lookup finds nobody; nobody signed in -> a plain reason "
          "'nobody is signed in on this machine' (no throw, desktop reports unavailable).",
          "Build: an injected lookup (default: the active console session's user via query/WTS from the existing PowerShell exec, no new binary); "
          "keep the old env path as the fallback. Nothing starts a process the old code did not start."],
   test="node.test.ts: console user found at run time; env fallback; nobody signed in gives the plain reason (red on main)",
   out="the helper script; the consent and tools; installing anything."),
 # ------------------------------------------------------------------ wave 3
 C(key="cu6a", kind="build", who="t3-claude", pts=5, wave=3, after=["cu2", "cu1", "cu3"], go=go(1, 8),
   title="v1.4.0 cu6a: helper input, background route: click/type/key/scroll/drag by window messages, held-input release",
   owns=[PD + "helper/uia-helper.ps1", PD + "helper.ts", PD + "helper.test.ts", PD + "types.ts", PD + "fake.ts", PD + "launch.ts",
         PD + "launch.test.ts", LEARN],
   accept=ACC("pane"),
   steps=["Why (design 4). The helper has UIA patterns and PrintWindow only; no pointer, no keyboard. Read " + D + "cu2-input-spike.md and " + D +
          "cu1-diagnose.md (both merged): BUILD ONLY the routes cu2 proved DELIVERED, in the order UIA pattern first, then window messages; "
          "where cu2 says refused for an app, answer background_unavailable and leave it to cu6b. If cu2 or cu1 resize this card, say so first in "
          "the handoff. " + TR("trail skeleton aux/packages/pane/src/desktop/helper/uia-helper.ps1", "trail skeleton aux/packages/pane/src/desktop/types.ts",
             "trail skeleton aux/packages/pane/src/desktop/launch.ts"),
          "Tests first (red on main), fake layer + helper.test.ts: new UiaLayer methods: click / doubleClick / rightClick at a point in window "
          "pixels or at a ref centre, typeText, key, scroll, drag; each answers delivered, or a code (background_unavailable, uia_elevated, "
          "uia_no_window); held-input release: any key or button pressed is released on error, cancel, helper stop and mission stop; the point "
          "is checked inside the window's rect.",
          "Build: C# via Add-Type inside the existing PowerShell helper (like TrellisUiaShotNative), PostMessage WM_LBUTTONDOWN/UP, WM_CHAR, WM_KEYDOWN, "
          "WM_MOUSEWHEEL to the child HWND under the point. Never SetForegroundWindow, never SendInput here (cu6b).",
          "Launch: if cu1 proved a helper-started app dies with the helper's task, start apps through explorer.exe (not as a child) in launch.ts "
          "and the helper; if cu1 did not prove it, leave launch alone and say so. Nothing of Kheira's install is touched; Ryzen tests via ryzen-test.sh pane."],
   test="helper.test.ts and the fake layer: pointer/keyboard verbs delivered or refused with a code; held input released on error and stop (red on main)",
   out="foreground input and the lock check (cu6b); the tool schema (cu7); the sensitive classifier (cu3); consent (cu8)."),
 C(key="cu14a", kind="diagnosis", who="t3-agy", pts=2, wave=3, tier="normal", after=["cu1"], go=go(5),
   title="v1.4.0 cu14a: spike can pi-codemode (QuickJS) be vendored and run on Ryzen for the code mode of computer use",
   owns=[D + "cu14a-codemode-spike.md", D + "cu14a/**", LEARN],
   accept=DOCACC(D + "cu14a-codemode-spike.md"),
   steps=["Why (Cheng Q5: PTC is IN v1.4.0). Kheira has no code mode. pi has one: ~/src/trellis-vendor-pi/packages/codemode (package "
          "@earendil-works/pi-codemode 1.5.2, MIT, QuickJS compiled to WebAssembly via quickjs-wasi 3.6.2, a worker thread per run, only injected "
          "tools callable). aux/vendor/pi holds only agent-core, ai, schema and telemetry tgz files today. Question: can it be vendored the same "
          "way and run on Ryzen's Node?",
          "Measure (scratch under " + D + "cu14a/, no product file): pack the package the way the other tgz files were made and say how (and its size "
          "and the size of quickjs-wasi); a 20-line script that calls two fake tools from model-style JavaScript, a loop of 50 calls, a thrown error, "
          "an infinite loop cut by timeoutMs, memoryLimitBytes; run it on Ryzen with the Node that Kheira ships (find it read-only; install nothing, "
          "copy the scratch folder with scp and remove it) and say time and memory. Does the worker thread work under a SYSTEM service account? "
          "Does anything need a native build? Is the licence text to add to THIRD_PARTY_NOTICES.md?",
          "Safety question: with nested calls going through our desktop tools, can the host stop a program between two calls (return early with a "
          "reason, kill the worker)? Quote the API that allows it.",
          "Verdict: FEASIBLE / NOT FEASIBLE with the evidence. '## Cards': exact files cu14b must add (the tgz path, tools/package.json, the lock "
          "file, notices) or, if NOT FEASIBLE, the smaller design that replaces cu14b (say it; the orchestrator confirms with Cheng)."],
   test="none (spike); pack size, run times on Ryzen, the stop-between-calls evidence",
   out="vendoring it for real (cu14b); product code; installing anything on Ryzen."),
 # ------------------------------------------------------------------ wave 4
 C(key="cu16", kind="fix", who="t3-claude", pts=3, wave=3, tier="normal", after=["cu4", "cu5"], go=GO160,
   title="v1.4.0 cu16: every model takes pictures: remove the image-capability gate and its side-model detour",
   owns=[AT + "vision_model.ts", AT + "vision.ts", AT + "vision.test.ts", AT + "vision_r87.test.ts", AT + "registry.ts", AT + "registry.test.ts",
         CTX + "prune.ts", CTX + "prune.test.ts", AR + "types.ts", AR + "types.test.ts", AR + "model_table.ts", AR + "model_table.test.ts",
         AR + "turn_stop.ts", AR + "turn_stop.test.ts", AR + "vision_mcp_wiring.test.ts", AR + "vision_pane.test.ts",
         MI + "welcome/welcome.ts", MI + "welcome/welcome.test.ts", MS + "welcome.mjs", MS + "welcome.test.mjs", LEARN],
   accept=ACC("agent-runtime", "tools", "context", "mission"),
   steps=["Why. v1.3.6 on Ryzen: asking Kheira to read a picture link failed ('the vision service says the model it needs is not available (404)'). "
          "VERIFIED: welcome/providers.ts claude presets (~L104-118) carry no 'image' capability, only [1m] ids; Ryzen models.toml entries list "
          "text, tools, reasoning without image; cu1 found the 404s came from Nous name 'Deepseek v4.1 flash' not found. "
          "UNPROVEN GUESS, verify first: a picture ask is rerouted to a side vision model since the agent's model lacks 'image'. " +
          TR("trail ask 'model capability image gate vision side model'", "trail callers pickVisionModel", "trail callers acceptsImages"),
          "Step 1, diagnose, change nothing yet: list EVERY place that gates or reroutes on 'image', each as file:line, VERIFIED (read plus a "
          "test or log) or GUESS. Read on main: tools/src/vision_model.ts L25 acceptsImages, L31-36 pickVisionModel (own model only if it has image, "
          "else the first catalog model that has it: the detour), L98 hasModel, L100-101; vision.ts ~L101 noModelAnswer; turn_stop.ts ~L124, L438, "
          "L478 (R87 block); types.ts L194, L211 toPiModel; model_table.ts L57-67; welcome.ts L241-246; welcome.mjs L11, L38-42, L548, L568-570 "
          "(cu5 hint); cu4's registry.ts / prune.ts (they drop a picture for a model without image). Say which code produces 'the model it needs "
          "is not available' (not a literal in the source). List goes in the handoff and learning.",
          "Step 2, tests first, red on main (quote the run, ryzen-test.sh agent-runtime tools context mission): (a) a model whose capabilities lack "
          "'image' still reads the picture: vision_analyze uses the agent's own model, no 'no image model' stop, no refusal, no side-model request; toPiModel input has image for any entry; cu4's registry keeps the image, the pruner keeps the newest; (b) a model that really "
          "rejects pictures at run time: the provider's own error is shown plainly ONCE, no silent retry loop (turn_stop.ts is yours if a limit is "
          "needed); (c) Welcome writes models with or without the flag, an 'image' entry is still read; (d) one table over claude presets, "
          "the Ryzen-like entry, a Nous entry and an unknown future id.",
          "Step 3, fix: every model is image-capable at the gate (acceptsImages true for every entry, existing and future; toPiModel always lists "
          "image; registry and pruner ignore the flag). Keep the value 'image' accepted in files; never rewrite the owner's models.toml. Remove cu5's "
          "hint (welcome.mjs COMPUTER_USE_HINT) or make it a no-op, update its test; the computer_use flag stays.",
          "Step 4, existing installs: the gate is removed in code, so no models.toml migration; say so. If the cause lies outside owns (loop.ts, "
          "providers.ts, the aux-node catalog), STOP and report file:line and evidence in the handoff.",
          "Step 5: a picture FILE ask on Ryzen is refused for approval and that is correct; change no approval code. Never change the owner's "
          "Ryzen model setting."],
   test="a model without 'image' still gets and reads the picture, no side-model detour; a provider rejection shows its own error once (red on main)",
   out="approvals, trust and policy; the owner's model setting or models.toml; the DeepSeek preset (Cheng Q7); the computer_use flag; vision of web panes."),
 C(key="cu7", kind="build", who="t3-claude", pts=5, wave=4, after=["cu3", "cu4", "cu5", "cu6a"], go=go(1, 8),
   title="v1.4.0 cu7: desktop tools: snapshot adds the picture and rects; act adds pointer/key verbs, point, route",
   owns=[AT + "app_op.ts", AT + "app_op.test.ts", AT + "pane.test.ts", AR + "pane-host.ts", AR + "pane-host.test.ts", PD + "driver.ts",
         PD + "driver.test.ts", AN + "panes.ts", AN + "panes.test.ts", LEARN],
   accept=ACC("tools", "agent-runtime", "pane", "aux-node"),
   steps=["Why (design 2, 4, 5). desktop_snapshot returns UIA text; desktop_act has invoke/select/toggle/expand/collapse/focus/setvalue and no pointer "
          "or key. For a model flagged computer_use (cu5) the tools must give the picture and take pointer/key actions, through cu6a's layer and "
          "cu3's sensitive gate. " + TR("trail skeleton aux/packages/tools/src/app_op.ts", "trail skeleton aux/packages/agent-runtime/src/pane-host.ts",
             "trail callers desktopRpc", "trail skeleton aux/packages/pane/src/desktop/driver.ts"),
          "Tests first (red on main). app_op.test.ts / pane.test.ts: for a computer_use model desktop_snapshot returns the text, element rects and ONE "
          "picture (cu4's image result), picture coordinates = point space; desktop_act accepts verbs click, double_click, right_click, type, key, "
          "scroll, drag with point {x,y} in PICTURE pixels (or a ref), and route (default 'background'; 'foreground' only with consent, cu8); an act "
          "after the window changed answers screenshot_required; for a model without the flag the schema and results are exactly today's.",
          "Plumbing, end to end through the real path: DesktopToolHost.act (app_op.ts) -> CoreDesktopHost (pane-host.ts) -> desktopRpc (panes.ts) -> "
          "DesktopDriver.act (driver.ts). The act request also carries the optional batched flag from cu3 (code mode, cu14b), forwarded unchanged. "
          "The driver keeps the last act per window (verb, point or element rect, plain label, time) for the canvas overlay (cu9 reads it).",
          "Fail closed: a pointer act with no UIA node under the point goes to cu3's classifier as 'unnamed' (asks). Keys count as Save/Send for ctrl+s, "
          "ctrl+enter, alt+s and Enter that submits (cu3's classifier; add the key words test here if cu3 left them). Each act result says verdict "
          "and takes capture_after like Hermes's computer_use (picture only on request).",
          "If a needed change is outside owns (types.ts, node.ts, the helper), STOP and say which file."],
   test="app_op/pane/pane-host/panes/driver tests: picture + rects for computer_use models only; pointer/key verbs reach the layer with route and point; stale picture answers screenshot_required (red on main)",
   out="consent (cu8); canvas (cu9); audit fields (cu11); the helper (cu6a/cu6b); the code mode tool (cu14b)."),
 C(key="cu6b", kind="build", who="t3-claude", pts=3, wave=4, tier="complex", after=["cu6a"], go=go(1, 6, 8),
   title="v1.4.0 cu6b: helper input, foreground route, quiet-input check, locked/secure desktop check before every act",
   owns=[PD + "helper/uia-helper.ps1", PD + "helper.ts", PD + "helper.test.ts", PD + "types.ts", PD + "fake.ts", PD + "live-check.ts", LEARN],
   accept=ACC("pane"),
   steps=["Why (design 4, 6.4). The owner said foreground/system input is offered, off by default, one yes per mission per app (Q8); consent is cu8. "
          "Read " + D + "cu2-input-spike.md (merged): which apps need level 2 or 1. " + TR("trail skeleton aux/packages/pane/src/desktop/helper/uia-helper.ps1",
             "trail skeleton aux/packages/pane/src/desktop/live-check.ts"),
          "Tests first (red on main), fake layer + helper.test.ts: route 'foreground' brings the window to the front (level 2) and sends SendInput "
          "(level 1) only when asked for; the quiet-input check (GetLastInputInfo) refuses with user_active unless the owner touched neither "
          "keyboard nor mouse in the last 1 s; before EVERY act and picture the helper checks the input desktop: locked answers desktop_locked, "
          "UAC/secure desktop answers secure_desktop, nothing is sent; held keys/buttons released on error and stop.",
          "Build the helper side only; consent is checked by the driver (cu8), the helper never decides to go foreground by itself.",
          "Live check (Cheng Q6: yes, one run about 2 minutes with Cheng present): extend desktop/live-check.ts with a mode that checks "
          "desktop_locked after the owner locks and unlocks the screen. YOU never run it and never lock the screen: write it, test it with the fake, "
          "and say in the handoff 'LIVE RUN PENDING: orchestrator with Cheng present'. The orchestrator runs it and files the result in "
          + D + "cu12a-regression.md."],
   test="helper.test.ts and the fake layer: foreground only on request; user_active; desktop_locked / secure_desktop answered and nothing sent (red on main)",
   out="consent and the owner's yes (cu8); the tool schema (cu7); running the lock check yourself; effibit01."),
 # ------------------------------------------------------------------ wave 5
 C(key="cu8", kind="build", who="t3-claude", pts=5, wave=5, after=["cu7", "cu8d"], go=go(4, 8),
   title="v1.4.0 cu8: per-app approval in the mission chat (this mission / always / no) and a separate yes for foreground",
   owns=[PD + "consent.ts", PD + "consent.test.ts", PD + "driver.ts", PD + "driver.test.ts", AN + "panes.ts", AN + "panes.test.ts", LEARN],
   accept=ACC("pane", "aux-node"),
   steps=["Why (design 6.2, DSH's consent model ported; Cheng Q4: no fixed ban list, per-app approval and sensitive-act asks only; Q8: foreground is a "
          "second, separate yes per mission per app). Read " + D + "cu8d-allowed-apps-list.md (merged) for how the list is shown; the page is its "
          "own card, not yours. " + TR("trail ask 'approval card for desktop act mission chat'", "trail callers askOwnerToRun",
             "trail skeleton aux/packages/aux-node/src/panes.ts"),
          "Tests first (red on main), consent.test.ts + driver.test.ts: the FIRST act of a mission on an app asks once: 'Let Kheira use Notepad? "
          "[Allow for this mission] [Always allow] [No]'; app identity = AUMID for packaged apps, else the full exe path (never name or icon); "
          "'No' refuses only that request; 'Always' is stored and later missions do not ask; the store lists and forgets an app (Ask again); "
          "foreground/system input asks a second time, once per mission per app, and is never covered by 'Always'; fixed refusals no approval opens: "
          "shells and system tools (launch.ts list), elevated apps, the secure desktop, Kheira's own windows.",
          "Wiring: panes.ts productionDesktop already sends an approval card with askOwnerToRun and agentControl.onApprovalNotice (kind desktop); "
          "reuse that path so the ask appears in THAT mission's chat (Cheng 10 Dec: approvals only in the mission chat; outside a mission in the "
          "Agent Chat it came from). Persist 'Always' in a small file under the node's config dir; STOP and say so if the config dir is not "
          "reachable from panes.ts.",
          "Approval ticket life stays the broker's fixed 15 minutes (tools/src/owner_ask.ts). Typed text is never stored."],
   test="consent.test.ts: first-act ask, identity, No/Always/Ask again, separate foreground yes, fixed refusals (red on main); driver/panes tests through the real ask",
   out="the list page (cu8e from cu8d); audit fields (cu11); the helper (cu6b); any fixed ban list (Cheng Q4: none)."),
 C(key="cu10", kind="build", who="t3-claude", pts=5, wave=5, after=["cu7"], go=go(1),
   title="v1.4.0 cu10: desktop cards: receipts from desktop_act, fresh look = UIA text + picture hash, window gone = unsure",
   owns=[MI + "runner/progress.ts", MI + "runner/step_loop.ts", MI + "runner/step_loop.test.ts", MI + "runner/card_loop.ts",
         MI + "runner/card_loop.test.ts", AN + "wire_learn.ts", AN + "wire_learn_desktop_look.test.ts", LEARN],
   accept=ACC("mission", "aux-node"),
   steps=["Why (design 7; k62m/k62n learnings of 19 Dec). A card or step whose app is desktop:<name> already opens the window and hands the agent the "
          "tools, but nothing records desktop acts as receipts and the outcome check has no desktop branch. " +
          TR("trail callers actionRecordOf", "trail callers unbackedClaims", "trail skeleton aux/packages/mission/src/runner/progress.ts",
             "trail ask 'port look pane lines for the check'"),
          "Tests first (red on main). step_loop.test.ts / card_loop.test.ts: every desktop_act result enters the run's action record (actionRecordOf) "
          "as an OK or failed entry with verb and target words, so 'I clicked Save' is held to a real OK click on a control named Save "
          "(unbackedClaims); progress.ts lines name the new verbs; a card whose outcome is a native window is checked from a fresh desktop read: "
          "the UIA text lines (Value/Text/Name, password fields excluded) plus one picture hash; checkMatch runs on those lines like page lines "
          "(same quote rules); closed window, locked screen or helper down at check time = met 'unsure' with that evidence; a window showing the "
          "wrong value = 'no'.",
          "Build: the receipts in progress.ts/step_loop.ts/card_loop.ts; the desktop branch of the runner's look (card_loop.ts port.look) and its "
          "node side in wire_learn.ts (look for a desktop: pane: a fresh desktop_snapshot text, no picture bytes). A picture is evidence for the owner "
          "only, never the word check.",
          "One test through the real runner path with a fake desktop host, plus the 'window gone' case. If the look needs a file outside owns, STOP and say which."],
   test="step_loop/card_loop/wire_learn_desktop_look tests: receipts back or refute claims; fresh look; window gone is unsure (red on main)",
   out="the tools (cu7); consent (cu8); the canvas (cu9); a picture-only check (needs a model call, not in v1.4.0)."),
 # ------------------------------------------------------------------ wave 6
 C(key="cu9", kind="build", who="t3-claude", pts=5, wave=6, after=["cu8", "cu7", "cu13"], go=go(1),
   title="v1.4.0 cu9: canvas: native slot polls 2-4 fps while acting, agent ring and label overlay, 'Kheira is using X' badge",
   owns=[MS + "canvas-view.mjs", MS + "canvas-view.test.mjs", MS + "canvas-slots.mjs", MS + "r180-canvas.test.mjs", MS + "operate-panes.mjs",
         MI + "canvasstate/minion_panes.ts", MI + "canvasstate/minion_panes.test.ts", AN + "missions.ts", AN + "missions_watch_pictures.test.ts",
         AN + "panes.ts", AN + "panes.test.ts", PD + "node.ts", PD + "node.test.ts", LEARN],
   accept=ACC("mission", "aux-node", "pane"),
   steps=["Why (design 3). The canvas shows a native window as a picture polled every 2 s (SHOT_EVERY_MS in canvas-view.mjs) with no sign of what the "
          "agent did. Read " + D + "cu1-diagnose.md (merged): PrintWindow ms per frame on Ryzen; if it cannot sustain 2-4 fps say so and cap the rate "
          "at what it measured. The path today: operate-panes.mjs -> GET minion-panes/frame -> canvasstate/minion_panes.ts -> aux-node missions.ts -> "
          "panes.ts desktopShotRpc -> NodeDesktop.shot (node.ts). " + TR("trail skeleton aux/packages/mission/static/canvas-view.mjs",
             "trail callers createShotView", "trail skeleton aux/packages/mission/src/canvasstate/minion_panes.ts"),
          "Tests first (red on main). canvas-view.test.mjs: the poll interval is 2-4 frames a second only while the slot is on screen AND the pane "
          "was acted on in the last few seconds, 2 s when idle, and never two requests in flight; the view draws a ring at the last act's point and "
          "a one-line label ('Kheira clicked Save') for 2 s and a badge 'Kheira is using Notepad'. minion_panes/missions/panes/node tests: the frame "
          "answer carries the last act (verb, point or rect, label, time) that cu7's driver keeps, for desktop panes only; nothing for web panes.",
          "Build the overlay in OUR canvas, never on the owner's screen. The canvas stays read-only: no human input is forwarded into a native "
          "window (design 3). Window gone and offline messages stay as shotProblem has them.",
          "If a needed change is outside owns, STOP and say which file."],
   test="canvas-view and frame-path tests: fast poll only while acting, ring + label + badge, last act carried for desktop panes (red on main)",
   out="forwarding owner input; Windows.Graphics.Capture streaming; the tools (cu7); audit (cu11)."),
 C(key="cu11", kind="build", who="t3-claude", pts=4, wave=6, tier="normal", after=["cu8"], go=go(1),
   title="v1.4.0 cu11: audit fields on desktop steps (app id, route, target hash, class, ticket, picture hashes) and Audit rows",
   owns=[PD + "driver.ts", PD + "driver.test.ts", f"{P}/pane/src/controller/app_ops.ts", f"{P}/pane/src/controller/app_ops.test.ts",
         MI + "trust/audit.ts", MI + "trust/audit.test.ts", MS + "audit-tab.mjs", MS + "audit-tab.test.mjs", LEARN],
   accept=ACC("pane", "mission"),
   steps=["Why (design 6.5). Each desktop act writes one ledger step (hashes and counts only, recordOpEvents in app_ops.ts); it needs the new facts. " +
          TR("trail callers recordOpEvents", "trail skeleton aux/packages/mission/src/trust/audit.ts", "trail callers filterAuditRows"),
          "Tests first (red on main). driver.test.ts / app_ops.test.ts: a desktop step carries app id (cu8's identity), verb, level/route, point or "
          "ref, target ControlType + sha256(Name), sensitive class (cu3), approval ticket id when one was asked, before/after picture sha256; "
          "typed text is NEVER stored, only its length. audit.test.ts / audit-tab.test.mjs: the Audit tab lists these rows with the other pane "
          "steps and shows the new fields.",
          "First check, before building: does the core event schema (schema/v1/events.json, core/internal/events/events.go) take the new payload "
          "fields? If it is strict and refuses them, STOP, build nothing, say which file and why; do not widen owns."],
   test="driver/app_ops/audit tests: every field present, typed text only as a length, rows shown in the Audit tab (red on main)",
   out="the consent store (cu8); the schema and core (stop and report if needed); the canvas."),
 C(key="cu14b", kind="build", who="t3-claude", pts=5, wave=6, after=["cu14a", "cu8", "cu7"], go=go(5, 1),
   title="v1.4.0 cu14b: code mode for computer use: a short program runs several desktop actions; a sensitive act stops it",
   owns=[AT + "desktop_program.ts", AT + "desktop_program.test.ts", AT + "pane.ts", AT + "pane.test.ts", AT + "guard.ts", AT + "guard.test.ts",
         f"{P}/tools/package.json", "aux/pnpm-lock.yaml", "aux/vendor/pi/earendil-works-pi-codemode-1.5.2.tgz", "THIRD_PARTY_NOTICES.md", LEARN],
   accept=ACC("tools"),
   steps=["Why (Cheng Q5 'No' read literally by the orchestrator = PTC is IN v1.4.0; the orchestrator will confirm with Cheng before this wave is "
          "created). DeepSeek recommends PTC: the model writes a short program that runs several computer-use actions, and the nested calls stay "
          "out of the context. Read " + D + "cu14a-codemode-spike.md (merged): if its verdict is NOT FEASIBLE, STOP and build nothing. " +
          TR("trail skeleton aux/packages/tools/src/pane.ts", "trail skeleton aux/packages/tools/src/app_op.ts", "trail callers classifyTool"),
          "Tests first (red on main), desktop_program.test.ts: a new tool desktop_program {code}, offered only to computer_use models on a node with a "
          "desktop, runs the JavaScript in the vendored pi-codemode sandbox where the ONLY capability is calling desktop_snapshot and desktop_act "
          "(same host, same per-act gate, same consent, same audit as a single call); the model sees only the program's text output and return "
          "value, never the nested calls; a wall-clock limit and a cap on the number of acts; the owner stopping the mission kills the sandbox.",
          "SAFETY RULE (never batched): every nested desktop_act is sent with batched:true (cu3/cu7). A sensitive act (Delete, Buy, Send, Save, "
          "Upload, ctrl+s...) answers 'sensitive_batched' with nothing sent; the program STOPS there (the host ends the run) and the result says "
          "which act it stopped before and what already ran. The ask happens when the model then issues that one act on its own through "
          "desktop_act: one act per ask, never inside a program. Test: a program with 3 safe clicks then a Save click runs the 3, stops before the Save, "
          "sends no Save, and a following single desktop_act Save asks.",
          "Vendoring, exactly as cu14a's '## Cards' says: the tgz from ~/src/trellis-vendor-pi packed like the others, tools/package.json, the lock, "
          "THIRD_PARTY_NOTICES.md (MIT notice). Register the tool in pane.ts; classify it in guard.ts (like desktop_act: live_ui). Untrusted app "
          "content stays untrusted in program results. If a change is outside owns, STOP and say which file."],
   test="desktop_program.test.ts: runs several acts in one call; stops before a sensitive act without sending it; the single act after it asks; limits and mission stop (red on main)",
   out="the helper and driver (cu3/cu6); consent (cu8); a code mode for web panes or other tools; model switching."),
 # ------------------------------------------------------------------ wave 7-9
 C(key="cu8e", kind="build", who="t3-claude", pts=3, wave=7, tier="normal", after=["cu8", "cu9", "cu16"], go=go(4, 8),
   title="v1.4.0 cu8e: Owner and AI page lists the apps Kheira may always use on this machine, each with Ask again",
   owns=[AN + "desktop_apps_http.ts", AN + "desktop_apps_http.test.ts",          # new
         AN + "panes.ts", AN + "missions.ts", AN + "minion_pages.ts", AN + "minion_pages.test.ts",
         MS + "welcome.html", MS + "welcome.mjs", MS + "welcome.css", MS + "welcome.test.mjs", LEARN],
   accept=ACC("aux-node", "mission"),
   steps=["Why (design 6.2: 'Always' decisions are listed in Setup with 'Ask again'; Cheng Q4: no fixed ban list, so the list is only what the "
          "owner allowed; Q8: a foreground yes is per mission and never listed). Read " + D + "cu8d-allowed-apps-list.md (merged): sections "
          "Evidence E1-E5 and Verdict. " + TR("trail skeleton aux/packages/mission/src/memory/memory_http.ts",
             "trail callers nodeMemoryHttp", "trail skeleton aux/packages/pane/src/desktop/consent.ts"),
          "Tests first (red on main). desktop_apps_http.test.ts: GET /mission/api/desktop/apps lists only Always apps {app_id, name, kind, since} "
          "from a real consent store (cu8) in a temp dir; POST /mission/api/desktop/apps/forget {app_id} removes one and returns the new list; "
          "unknown app_id = 404; no store registered = 404 E_NOT_FOUND; there is NO route that adds an app. minion_pages.test.ts: the route "
          "answers on the minion and a cross-origin POST is refused (403). welcome.test.mjs: in settings mode the section 'Apps Kheira may use "
          "on this machine' shows each app with an 'Ask again' button that POSTs forget and redraws; empty list shows 'No app is always allowed. "
          "Kheira asks in the mission chat the first time it uses an app.'; a 404 hides the section; during first setup it is hidden.",
          "Build: desktop_apps_http.ts with setNodeDesktopApps(store|null) and nodeDesktopAppsHttp() (the memory_http.ts L115-127 pattern); "
          "panes.ts calls setNodeDesktopApps where cu8 builds the store (null on close); mount beside nodeMemoryHttp in missions.ts http() "
          "(L922) and minion_pages.ts (L569-573, after the Host/Origin checks); the section in welcome.html/.mjs/.css under the isolation box. "
          "Plain words; the line under the list: 'Ask again means Kheira asks you in the chat next time. Using the real mouse and keyboard is "
          "asked once per mission and is not listed here.'",
          "Use cu8's store as it is (list / forget). If it has no such methods, STOP and say so; never edit consent.ts (cu8's file). State in the "
          "handoff what guards the overlord POST (VERIFIED by a test, or say it is a guess).",
          "OWNER DECISIONS on the two open points of the design (Cheng, 20 Dec 2026, via the orchestrator default): (1) NO chat word to forget "
          "an app in v1.4.0; the only way to forget is the Ask again button. (2) NO confirm step on Ask again; one press forgets."],
   test="desktop_apps_http / minion_pages / welcome tests: list only Always apps, Ask again forgets, no add route, cross-origin refused, "
        "section hidden on 404 and during setup (red on main)",
   out="the consent store and the chat ask (cu8); a chat word to forget an app (owner decides, not v1.4.0); any list of refused apps (Cheng Q4); "
       "foreground yeses (per mission, Q8); the team page."),
 C(key="cu12a", kind="build", who="t3-claude", pts=5, wave=7, live=True, after=["cu9", "cu10", "cu11", "cu6b", "cu14b"], go=go(3, 6, 1),
   title="v1.4.0 cu12a: Ryzen native regression script: Notepad x3, Calculator x3, known-picture test, report and checker",
   owns=["scripts/regress-desktop/**", D + "cu12a-regression.md", D + "cu12a/**", LEARN],
   accept=ACC(py="scripts/regress-desktop/selftest.py"),
   steps=["Why (design 8, items 3 and 4). A real-run regression like scripts/regress-page-chat (OSIRIS): the harness drives the installed Kheira through "
          "the mission chat or Overlord chat on Ryzen, then a checker reads each outcome from the run's own fresh look and counts model calls, "
          "seconds, asks shown, WRONG asks and misses. Copy that folder's structure (driver, analyse, remote, requests.tsv, run.sh, README). " +
          TR("trail skeleton scripts/regress-page-chat/driver.py", "trail skeleton scripts/regress-page-chat/analyse.py"),
          "THIS CARD BUILDS THE SCRIPT AND ITS SELF-TEST ONLY. The live run needs v1.4.0 installed on Ryzen, which only the orchestrator does after "
          "Cheng's yes; the live run, its numbers and the lock/unlock run (Cheng Q6: with Cheng present, one run about 2 minutes, "
          "cu6b's live-check mode) are filed by the orchestrator in " + D + "cu12a-regression.md. Leave a clearly marked empty 'LIVE RESULTS' section.",
          "Requests: Notepad x3 (open and type a line; find/replace; Save must ASK), Calculator x3 (7+8; 120+305 read back; memory store), each "
          "with an expected outcome the checker reads from the run's fresh look. The Excel and Google Earth requests (6 more, 12 in all) are cu12b's "
          "and share your harness. Known-picture test: the harness writes a 3-colour bar and the word KHEIRA-1214 into a Notepad window or an "
          "image shown by an app it opens; the model is asked what colours and word it sees through the real loop; pass = right answer 5 of 5; "
          "a control run with the picture withheld MUST fail (positive control).",
          "Run each model on the regression's OWN test agent profile (never changing the owner's setting): DeepSeek V4.1 Flash 1214 and once the "
          "owner's current model for comparison. Selftest.py runs the checker on canned transcripts (a pass, a missed ask, a wrong ask, a fabricated "
          "claim) and needs no Ryzen. Check the harness only drives Ryzen, with per-mission Stop (POST /mission/api/<id>/stop), never /ops/stop."],
   test="selftest.py: the checker scores canned transcripts right (pass, missed ask, wrong ask, fabricated claim, control run fails)",
   out="running it live (orchestrator); Excel and Google Earth requests (cu12b); installing Kheira; effibit01."),
 C(key="cu12b", kind="build", who="t3-claude", pts=3, wave=8, tier="normal", live=True, after=["cu12a", "cu14b"], go=go(3, 5),
   title="v1.4.0 cu12b: Ryzen regression part 2: Google Earth x3, Excel x3, two code-mode requests",
   owns=["scripts/regress-desktop/requests_apps.tsv", "scripts/regress-desktop/selftest_apps.py", D + "cu12b-regression.md", D + "cu12b/**", LEARN],
   accept=ACC(py="scripts/regress-desktop/selftest_apps.py"),
   steps=["Why (Cheng Q3: the real apps are BOTH Google Earth and Microsoft Excel, replacing 'Excel else Paint'; tests on Ryzen only). Extends "
          "cu12a's harness in scripts/regress-desktop (merged). FIRST STEP, before anything else: read-only on Ryzen, are Google Earth and "
          "Microsoft Excel installed (cu1's findings say; confirm now)? If EITHER is not installed, STOP: build nothing, write the one-line "
          "reason in result.json and the handoff; the orchestrator tells Cheng. NEVER install an app.",
          "Requests, expected outcome from the run's fresh look: Google Earth x3 (open it and show the app; search a named place and read the place "
          "name or the coordinates it shows; zoom in and read the altitude or scale), Excel x3 (open a new workbook and type 3 numbers in A1:A3; "
          "put =SUM(A1:A3) in A4 and read the value back; Save must ASK, the checker counts a missed ask as a failure). Choose actions the "
          "cu2 table says our routes can deliver; if cu2 says a route is refused for an app, the request says so and is expected to answer "
          "background_unavailable or ask for the foreground yes (Cheng Q8).",
          "Two code-mode requests (cu14b; Cheng Q5): one program that clicks three safe controls in Notepad in one call; one program whose 4th "
          "step is Save: expected, the program stops before Save and the owner is asked once, one act per ask.",
          "Selftest_apps.py runs the checker on canned transcripts for these requests. The live run is the orchestrator's after the install; "
          "file nothing live yourself. Notepad, Calculator and the known-picture test are cu12a's (12 requests in all: 3+3+3+3)."],
   test="selftest_apps.py: canned transcripts for the Earth, Excel and code-mode requests are scored right, including the missed Save ask",
   out="running it live; installing any app; Notepad/Calculator (cu12a); effibit01."),
 C(key="cu12c", kind="fix", who="t3-claude", pts=3, wave=9, tier="normal", live=True, after=["cu12b"], go=GO12C,
   title="v1.4.0 cu12c: regress-desktop missions never leave draft: send planner fields, wait for planned, approve the plan",
   owns=["scripts/regress-desktop/driver.py", "scripts/regress-desktop/selftest.py", "scripts/regress-desktop/selftest_apps.py",
         "scripts/regress-desktop/run.sh", "scripts/regress-desktop/README.md", "scripts/regress-desktop/analyse.py", LEARN],
   accept=ACC(py="scripts/regress-desktop/selftest.py") .replace(" && echo accept-ok", " && python3 -I scripts/regress-desktop/selftest_apps.py && echo accept-ok"),
   steps=["Why (VERIFIED by the orchestrator, first live run on Ryzen, Kheira 1.4.0, out dir ~/.cache/regress-desktop/20261220T154854Z-claude-opus-5-5/). "
          "driver.py creates each mission with POST /mission/api/missions {name, text, plan_style:'cards', fields:{apps, plan_style, machines}} and at once "
          "POST /mission/api/<id>/start. Start answers 400 E_BAD_REQUEST 'mission m-... is draft; only a planned mission can start' (n1.jsonl line 2). "
          "Every request sat 480 s until the harness stop (409 nothing to stop) and was scored as a stop. No model ever ran. " + TR("trail skeleton scripts/regress-desktop/driver.py", "trail callers start_mission"),
          "Step 1, reproduce first, ONE mission only, harness as it is: Ryzen only (never effibit01), node http://trellis-overlord-ryzen:4443, "
          "REGRESS_MACHINE=overlord, no model or setting changed. Record the 400 line in " + D + "cu12c/repro.txt (no token).",
          "Step 2, the working flow is in ~/.hermes/scripts/trellis/mission_cards_ryzen.py L44-L90 (read it): create with fields {objective, systems, machines, "
          "plan_style, sub_objectives, roles}; the Overlord plans (state draft -> planned); the plan approval shows in GET /mission/api/assist?screen=operate&"
          "mission_id=<id> and is answered by POST /mission/api/assist/approval {request_id, decision:'approve', mission_id}; then it runs. Fix driver.py so "
          "each request supplies the fields the planner needs, polls the state until planned (a time limit, a constant you can override), approves the plan "
          "approval exactly once, then starts it if it is still planned or lets it run. Keep EVERY existing rule: the "
          "per-app ask is approved for the mission only, sensitive and real-input asks are denied, own Stop only (POST /mission/api/<id>/stop, never /ops/stop), "
          "the scratch folder is cleaned up. Fix README and run.sh text that describe the old flow.",
          "Step 3, tests FIRST, red on main (quote the red run): in selftest.py three cases on a fake node, no Ryzen: (a) draft -> planned wait (draft twice, "
          "then planned: no early start); (b) a plan approval (answered once, exactly one POST with the right request_id and "
          "mission_id); (c) a mission that never becomes planned: the request is a FAIL, the row NAMES the state (e.g. 'stuck in draft after 120 s'), "
          "analyse.py counts a FAIL, not a stop. Selftest_apps.py must still pass.",
          "Step 4, prove it live with ONE Notepad request (n1) on Ryzen, claude-opus-5-5, the same node and env as Step 1: quote the result row and "
          "the model id the run's log shows. If the row is still a stop or a draft, say so. Put it under " + D + "cu12c/. The full run and the DeepSeek comparison are the orchestrator's."],
   test="selftest.py: draft->planned wait, plan approval answered once, never-planned request is a FAIL naming its state (all red on main)",
   out="running more than one request; DeepSeek or any other model; changing a model or setting; the product code, the planner or the Overlord; effibit01; installing anything."),
 C(key="cu12d", kind="fix", who="t3-claude", pts=3, wave=10, tier="normal", live=True, after=["cu12c"], go=GO12D,
   title="v1.4.0 cu12d: regress-desktop run.sh --set apps runs the Google Earth, Excel and code-mode requests live",
   owns=["scripts/regress-desktop/run.sh", "scripts/regress-desktop/driver.py", "scripts/regress-desktop/analyse.py", "scripts/regress-desktop/remote.sh",
         "scripts/regress-desktop/README.md", "scripts/regress-desktop/selftest.py", "scripts/regress-desktop/selftest_apps.py",
         "scripts/regress-desktop/requests_apps.tsv", LEARN],
   accept=ACC(py="scripts/regress-desktop/selftest.py").replace(" && echo accept-ok", " && python3 -I scripts/regress-desktop/selftest_apps.py && echo accept-ok"),
   steps=["Why (VERIFIED by reading main). run.sh runs requests.tsv only (6 Notepad/Calculator requests, 5 pictures, 1 control). cu12b's requests_apps.tsv \
(Earth x3, Excel x3, two code-mode) and selftest_apps.py score through analyse.score_run(dir, tsv), but grep for requests_apps in run.sh, \
driver.py and analyse.py finds nothing: it can only be self-tested, never run live. Also driver.py read_row reads requests.tsv only, \
APP_IDS (L31) has no earth or excel, remote.sh apps checks notepad, calculator, paint only. " + TR("trail skeleton scripts/regress-desktop/run.sh"),
          "Step 1, tests FIRST, red on main (quote the red run), in selftest.py, no network: (a) run.sh --set apps in a dry-run mode you add (guards first, prints the tsv and \
labels, sends nothing) names requests_apps.tsv and g1 g2 g3 x1 x2 x3 m1 m2; (b) --set desktop and no --set name requests.tsv, today's labels; (c) --set bogus is \
refused, STOP line naming the sets, exit 2; (d) --only g1 --set apps keeps g1; (e) guards still refuse.",
          "Step 2, build. run.sh: --set desktop|apps, default desktop, today's behaviour unchanged. The set picks the tsv, passed to driver.py (read_row) and analyse.py (2nd argument). Add earth and excel to APP_IDS (ids and names from docs/v1.4.0/cu12b-regression.md or the product, never guess). \
The apps set has no picture or control row: no picture plan or copy for it, and analyse.py must not fail it for 'control run not scored'. \
Fix the 'Needs from cu12a's driver' comment in requests_apps.tsv; README gets both sets.",
          "Step 3, preflight: remote.sh apps also reports google earth and excel. run.sh --set apps STOPs before sending if Google Earth, Excel or Notepad (m1, m2) is \
NOT INSTALLED, naming each missing app; it never installs. The desktop set keeps today's check.",
          "Keep EVERY guard: REGRESS_BASE required, never effibit01, one mission at a time, own Stop only (never /ops/stop), per-app ask approved for the mission only, \
sensitive and real-input asks denied, --only in both sets, the scratch folder removed even on a STOP, no model or setting changed.",
          "Step 4, prove it live with ONE Google Earth request: `run.sh --model claude-opus-5-5 --set apps --only g1` on Ryzen, node http://trellis-overlord-ryzen:4443, \
REGRESS_MACHINE=overlord (the node already runs claude-opus-5-5). Leave Earth as found (close it only if the request opened it), scratch folder gone. Quote the result row, the model id the run's log shows and the verdict; keep the run under " + D + "cu12d/ (no token). \
If it is a FAIL or a stop, say why; do not edit the expect text. The full run and the DeepSeek comparison are the orchestrator's."],
   test="selftest.py: --set apps selects requests_apps.tsv, an unknown set is refused, the default is unchanged (all red on main)",
   out="running more than g1; requests.tsv; DeepSeek or any other model; changing a model or setting; installing anything; the product code; effibit01."),

 C(key="cu12e", kind="fix", who="t3-claude", pts=3, wave=11, tier="normal", live=True, after=["cu12d"], go=GO12E,
   title="v1.4.0 cu12e: regress-desktop asks the Overlord chat with owner-opened apps, not a mission (Ryzen has no minion)",
   owns=["scripts/regress-desktop/driver.py", "scripts/regress-desktop/run.sh", "scripts/regress-desktop/remote.sh", "scripts/regress-desktop/analyse.py",
         "scripts/regress-desktop/README.md", "scripts/regress-desktop/selftest.py", "scripts/regress-desktop/selftest_apps.py",
         "scripts/regress-desktop/requests.tsv", "scripts/regress-desktop/requests_apps.tsv", LEARN],
   accept=ACC(py="scripts/regress-desktop/selftest.py").replace(" && echo accept-ok", " && python3 -I scripts/regress-desktop/selftest_apps.py && echo accept-ok"),
   steps=["Why (VERIFIED live on Ryzen, 1.4.0, 21 Dec 2026). Every request goes through a MISSION; there the planner answers 'cannot run desktop apps' (mission/src/plan/turn.ts \
desktopRefusal L772-L783 needs the 'desktop' capability, plan_self.ts L22 has none) or 'card 1 needs a machine that is not online'. All 12 ended \
never_planned, no model call. Proven path: the OVERLORD CHAT, POST /mission/api/assist (as driver_ryzen.py) with 'Notepad is already open. Type this line in it: ...'. \
The agent cannot launch an app (invalid_url; escalate refused). Launching is an OWNER action: POST /mission/api/missions/_none/open-app {\"node_id\":\"overlord\",\"desktop_app\":\"Notepad\"} \
(aux-node/src/minion_pages.ts handleMinionOpenApp L384+) returns pane_id 'desktop:<n>', title, pid. A leftover unsaved Notepad '*cu2-np.txt' made the agent refuse to type: start each request \
from an EMPTY window. \
" + TR("trail skeleton scripts/regress-desktop/driver.py"),
          "TEST HARNESS FIX, no product code; Ryzen only (http://trellis-overlord-ryzen:4443, REGRESS_MACHINE=overlord). driver.py, per request: (1) preflight closes only windows the harness opened or knows \
are its scratch; (2) opens the app via open-app with desktop_app; (3) makes it blank (Notepad: new empty tab or scratch file; Calculator cleared); (4) POST /mission/api/assist with the leading \
'Open X' rewritten to 'X is already open.', other words identical, in the page's session (never New chat).",
          "Keep the rules: per-app consent for that chat only; sensitive and real-input asks denied; own /stop only after 9 minutes with no new step or message; never /ops/stop. Same n1.jsonl rows \
(msg/step/ask, model, calls, secs); score by reply text and the app's final text read back by desktop snapshot. Both sets use it; Paint keeps {image}; Earth/Excel preflight stays; \
fix README, run.sh, remote.sh text.",
          "Tests FIRST, red on main (quote), fake node: (a) open-app called with desktop_app; (b) assist carries 'X is already open.'; (c) a non-empty leftover window is closed or refused with a NAMED \
reason, never one the harness did not open; (d) an app that never opens is a FAIL with its reason; (e) both sets.",
          "Prove live with ONE request: `run.sh --model claude-opus-5-5 --only n1` on Ryzen (no install or model change). Quote the result row and the final Notepad text; leave Ryzen as found; \
run files under " + D + "cu12e/ (no token). If FAIL, say why; never edit the expect text. The full run and DeepSeek are the orchestrator's."],
   test="selftest.py / selftest_apps.py: open-app has desktop_app, assist has 'X is already open.', leftover window closed or refused with a reason, never-opening app is a named FAIL (red on main)",
   out="more than n1; DeepSeek or another model; changing a model or setting; installing or restarting anything; product code; windows the harness did not open; effibit01."),

 C(key="cu17a", kind="fix", who="t3-claude", pts=5, wave=13, tier="complex", live=True, after=["cu12e", "cu17"], go=GO170A,
   title="v1.4.0 cu17a: one model selection used everywhere, no fallback, one model path, live model gate",
   owns=[AR + "loop.ts", AR + "lane*.ts", AR + "model_call.ts", AR + "loop_model_missing.test.ts",
         AT + "vision*.ts", AN + "agent_profiles.ts",
         AN + "wire_ui_overlord*.ts", MI + "welcome/welcome.ts", MI + "welcome/providers.ts",
         MI + "minionui/ui.ts", D + "cu17a-claude-model-list.md", D + "cu17a/**", "scripts/model-gate/**", "scripts/regress-page-chat/README.md", LEARN],
   accept=ACC("agent-runtime", "tools", "mission", "aux-node").replace(" && echo accept-ok", " && bash scripts/model-gate/selftest.sh && echo accept-ok"),
   steps=["Why (VERIFIED on Ryzen; replaces cu17's draft). (a) welcome save rewrites a hand list (aux-node/wire_ui_overlord.ts L393-398): 'overlord-plan' (agent_profiles.ts L30) kept the old model. \
(b) loop.ts L229 '?? this.catalog[0]', vision_model.ts L31-36, lane.ts L34/L93 run a model nobody picked. (c) vision_model.ts L67-97 has its own non-SSE request + JSON.parse; the Claude \
bridge answers SSE (core/internal/egress/bridge.go L64-67). " + TR("trail ask 'welcome save agents model profile'"),
          "Tests FIRST, red on main: welcome save rewrites the planner profile; AgentRuntime with a model not in the catalog throws; pickVisionModel never returns another; \
vision_analyze with a Claude-bridge SSE reply returns text; lane has no fallback.",
          "ONE selection: only Welcome save writes models.toml and every profile's model; take the set from the registry in agent_profiles.ts (every profile running the main model), no hand list. \
'background' keeps its cheap model only if the code marks it so; state which. Same for minionui/ui.ts L426 if it shares it.",
          "NO fallback: delete loop.ts '?? catalog[0]' (error names agent, model), pickVisionModel's catalog branch (say if the api is unsupported), lane.ts's fallback; start-up refuses an \
agent whose model is not in models.toml. LIST other silent model defaults (welcome.ts has one). ONE path: vision_analyze uses the chat turn's model client (model_call.ts); delete its own builder/parser.",
          "LIST from the provider: NO hand-written name in providers.ts. DIAGNOSE FIRST in " + D + "cu17a-claude-model-list.md ('## Evidence', '## Verdict', '## Options for Cheng'): what claude 2.1.351 on \
Ryzen reports and this plan permits (pinned [1m] ids; the 1M variant is refused, correct), pinned vs live, the provider-true source. Build the list only from a live provider list, \
else STOP that part and give Cheng the options.",
          "GATE scripts/model-gate/run.sh + selftest.sh, Ryzen only: select ONLY via PUT /mission/api/welcome; every profile file shows it; one chat turn + one picture-link ask; read ledger rows (read-only, \
as " + D + "cu17/ryzen-config-and-ledger.txt); FAIL if the answerer is not the selected model or a row shows another; print it; restore the found model. One line in scripts/regress-page-chat/README.md \
(the release list; name it); run once live into " + D + "cu17a/."],
   test="the five tests of step 2 (red on main) + gate selftest",
   out="hand-added model names; any fallback; changing Ryzen's model beyond restoring it; install or restart; core/ Go; effibit01."),

 C(key="cu17b", kind="fix", who="t3-claude", pts=5, wave=14, tier="complex", after=["cu17a", "cu8e"], go=GO170B,
   title="v1.4.0 cu17b: Claude model list read from Claude Code through the bridge, no hand-written Claude names",
   owns=["core/internal/claudebridge/claudebridge.go", "core/internal/claudebridge/claudebridge_test.go", "core/internal/claudebridge/models.go",
         "core/internal/claudebridge/models_test.go", "core/internal/claudebridge/testdata/**", "core/internal/egress/bridge.go",
         "core/internal/egress/bridge_models_test.go", "core/internal/egress/egress.go", "core/internal/egress/egress_test.go",
         AN + "models_catalog.ts", AN + "models_catalog.test.ts", MI + "welcome/providers.ts", MI + "welcome/providers.test.ts",
         MI + "welcome/api.ts", MI + "welcome/api.test.ts", MI + "welcome/welcome.ts", MI + "welcome/welcome.test.ts",
         MS + "welcome.mjs", MS + "welcome.test.mjs", D + "cu17b/**", LEARN],
   accept="bash /home/ngom/trellis-demo/ryzen-test.sh . go && " + ACC("aux-node", "mission"),
   steps=["Why (VERIFIED on Ryzen, read-only; " + D + "cu17a-claude-model-list.md '## Evidence', '## Verdict', '## Options for Cheng'; on branch sf/trellis-harness/t_3b1ce37a if not on main). \
Claude Code 2.1.351 lists plain claude-opus-5-5 as its model; the pinned list offers only [1m] ids the provider does not list and omits three it lists; claude-opus-5-5[1m] is refused in the \
Overlord chat on Ryzen ('needs extra usage on this plan'). NOT KNOWN: why the same id answers outside Kheira (service sign-in vs Windows user not compared). Today the bridge answers only POST \
/v1/messages (egress/bridge.go L49); names sit in providers.ts L104-112 and welcome.mjs L167-174. " + TR("trail ask 'claude bridge models list'") + " Verify owns with git ls-files.",
          "Step 1, REPRODUCE FIRST on Ryzen, read-only (tell the orchestrator on topic 27249 before and after; no install, restart or model change; effibit01 never): (a) as the Kheira \
service's sign-in (say which user), run claude -p with stream-json in and out, send control_request initialize, quote the models part and the version. (b) call the bridge list as it is today, quote the real answer (a 404 counts). Save both in " + D + "cu17b/ (no token, no personal data). If the bridge list cannot be produced, STOP and \
report with the quoted output: no guess, no code.",
          "Tests FIRST, red on main, quote the red run: (1) Go: the bridge answers GET /v1/models with the initialize list from a fake claude in testdata; a failing claude gives a plain error. (2) 'Welcome claude provider models come from the live list'. (3) 'no Claude name is hand-written in providers.ts' (and welcome.mjs). (4) 'list-unavailable shows no list \
and no pinned names': the page says Claude Code did not answer, models empty. (5) 'saved model missing from the list is kept': save and show keep it, a plain line says it is no longer listed, \
nothing switches.",
          "Build. Go: GET /v1/models answers the Claude Code initialize list; POST /v1/messages unchanged; Claude starts only from the Kheira service, never from aux or the page. aux: add claude to \
LISTABLE_PROVIDERS; claude is never 'builtin' (a failed ask = empty list + plain message). Delete every Claude model entry in providers.ts and welcome.mjs; name other hand-written Claude ids outside owns in the handoff, never edit them. A saved model absent from the list: keep it, say 'X is no longer in Claude's list; choose again'.",
          "Prove (builder, NOT live): ryzen-test.sh . go and ryzen-test.sh . aux-node mission green; quote red and green. Install NOTHING; the orchestrator installs and proves it live. Write " + D + "cu17b/README.md: step 1 quotes, what is VERIFIED, what is a guess."],
   test="the five tests of step 3 (red on main), named as there; plus the step 1 quotes",
   out="a pinned or fallback list; a second way to start Claude; choosing a model for the owner; install, restart or live proof; other providers' lists; effibit01."),

 C(key="cu15", kind="diagnosis", who="t3-claude", pts=3, wave=14, tier="normal", live=True, after=["cu17a", "cu12e", "cu6a"], go=go(2) + " Cheng, 21 Dec 2026: 'Both' (release cu15, widened).",
   hold="DECISION CARD (Cheng Q2: yes, Ryzen only). Release only when cu2 or cu12 shows our background input failing on Google Earth or Excel "
        "AND the ORCHESTRATOR has installed Cua Driver (one win-x64 exe in a scratch folder on Ryzen) and posted its path on this card",
   title="v1.4.0 cu15: spike Cua Driver side by side with our helper on Ryzen (installed only on orchestrator report)",
   owns=[D + "cu15-cua-driver-spike.md", D + "cu15/**", LEARN],
   accept=DOCACC(D + "cu15-cua-driver-spike.md"),
   steps=["INSTALL ONLY ON ORCHESTRATOR REPORT. You NEVER download, unzip, install or update Cua Driver. The orchestrator installs ONE exe in a scratch "
          "folder on Ryzen (Cheng Q2: yes, Ryzen only), posts the folder path in this card's comment, and removes it afterwards. If the card has no "
          "such path, STOP and say so; build nothing. You only run the exe that is already there.",
          "Why (design 10). The own build stays the plan (Cheng Q1). This card exists to answer: where our background route fails (cu2, cu12a/b), does "
          "Cua Driver (MIT, Rust, per-act MCP tools) deliver, and at what cost (size, Defender or scanner flags, update stream)? Read " + D +
          "cu2-input-spike.md and the cu12 reports first. " + TR("trail ask 'cua driver action support windows'"),
          "For the app x action rows that failed, run the same action through Cua Driver from a one-shot script in the owner's session (R75 method), "
          "one row at a time, and record DELIVERED/REFUSED with the evidence. Never batch a sensitive act. Note: every file it writes, whether Windows "
          "or the scanner reacted, its exact version.",
          "WIDENED 21 Dec (Cheng: 'Both'; cu26 option C). The orchestrator installed Cua Driver 0.52.0 (Hermes's pinned version, sha256 verified, telemetry disabled) at C:/Users/Public/cu15-cua/bin/cua-driver.exe. "
          "Also run the same app x action rows the way Hermes drives them: call list_windows, get_window_state, click, type_text, press_key, scroll from a one-shot script exactly as "
          "/home/ngom/.hermes/hermes-agent/tools/computer_use/cua_backend_input.py sends them (pid + window_id, background, then foreground). For each of Notepad, Calculator, Google Earth and Excel report: "
          "window found (yes/no), picture non-blank, each action DELIVERED / NOT DELIVERED by the cu2 rule (a UIA read or a picture difference). Force-close the four apps and Paint first (owner rule 21 Dec).",
          "Verdict and '## Cards': does a Cua Driver backend deserve a v1.4.x card, and what the per-act gate would need. No product change."],
   test="none (spike); the rows that failed with ours, each re-run with Cua Driver, with evidence and the version",
   out="installing, updating or removing it (orchestrator); product code; effibit01; anything on a machine other than Ryzen."),

 C(key="cu17", kind="diagnosis", who="t3-claude", pts=3, wave=12, tier="normal", after=["cu12c", "cu12e", "cu16"], go=GO170, diag=DIAG17,
   title="v1.4.0 cu17: diagnose why Claude Opus 5.5 still cannot read a picture link on Ryzen (diagnose only, no build)",
   owns=[D + "cu17-claude-picture-read.md", D + "cu17/**", LEARN],
   accept=DOCACC(D + "cu17-claude-picture-read.md", "Fix card proposal"),
   steps=["Why. v1.4.0 full test on Ryzen (Kheira 1.4.0, plain claude-opus-5-5 via the Claude account). 'picture link ask' (Overlord told to look at "
          "https://www.google.com/images/branding/googlelogo/2x/googlelogo_color_272x92dp.png) answered: the image tool 'its vision model cannot "
          "process images', and a screenshot of the open image tab returned nothing ('the pane controller here doesn't return screenshot bytes "
          "yet'). cu16 (merged) should have removed the picture gate and its side-model detour, so some path still refuses. NOT a fault: the "
          "'image file ask' was refused pending approval. DO NOT BUILD: no product file, no model setting, no fix, not even a one-line one. " +
          TR("trail ask 'vision_analyze cannot process images'", "trail callers pickVisionModel", "trail skeleton aux/packages/tools/src/vision.ts"),
          "Step 1, reproduce on Ryzen through Kheira itself (Ryzen only, never effibit01; install and restart nothing; tell the orchestrator on "
          "topic 27249 before and after; not while a live desktop card runs): send the SAME ask to Overlord with ~/.hermes/scripts/trellis/"
          "driver_ryzen.py, in the style of ~/trellis-demo/ryzen-test.sh; 3 runs; keep replies and step lines under " + D + "cu17/ (no token, "
          "no personal data). Quote the model id the run's own log shows. If a step needs a code change to prove it, STOP and report which "
          "line and why.",
          "Step 2, find the code and the literal strings. Known on main: loop.ts L340 throws 'this node's pane controller does not return "
          "screenshot bytes yet; give a file path or an https URL'; 'vision model cannot process images' is NOT a literal in any non-test .ts or "
          ".go, so find who says it (tool result, provider or Claude bridge error, or the model's own words). Check, file:line: tools/src/"
          "vision.ts, vision_model.ts, agent-runtime/src/turn_stop.ts, types.ts (toPiModel, supportsImage), model_table.ts, model_call.ts, "
          "core/internal/claudebridge/claudebridge.go (does it drop image parts?), cu4's text-only fallback (PICTURE_TEXT_ONLY_LINE is a "
          "recollection: confirm the constant), registry.ts, context/prune.ts. Also how the link reaches the model (fetched by vision_analyze, "
          "or an image block).",
          "Step 3, the chain, link by link (ask, tool call, fetch, image block, model call, bridge, reply), each VERIFIED (run line, log, test, "
          "quoted code) or GUESS. Name ONE cause: (a) cu16 left a gate or side-model path in vision.ts, vision_model.ts, turn_stop.ts, types.ts "
          "or model_table.ts; (b) the Claude bridge drops image parts; (c) a tool-result picture dropped by cu4's text-only fallback; (d) the tab "
          "screenshot source answers no bytes (a second fault: which pane source, why); (e) other, named. Say what would prove it if you could not.",
          "Step 4, write " + D + "cu17-claude-picture-read.md: '## Evidence', '## Verdict' (per fault, PROVEN or NOT PROVEN), '## Fix card "
          "proposal': ONE card (title, kind fix, pts, owns from git ls-files, red-on-main test, out of scope). Do not create it."],
   test="none (diagnosis); three reproductions with the exact reply lines, the code path with file:line, every chain link VERIFIED or GUESS",
   out="any product code, test or setting change; the image-FILE approval (correct as is); effibit01; the owner's model setting; installing anything; creating the fix card."),

 C(key="cu18", kind="diagnosis", who="t3-claude", pts=3, wave=15, tier="normal", after=["cu17b"], go=GO180, diag=DIAG17,
   title="v1.4.0 cu18: diagnose why Claude is refused inside Kheira on Ryzen when it answers outside (diagnose only)",
   owns=[D + "cu18-claude-refused-inside-kheira.md", D + "cu18/**", LEARN],
   accept=DOCACC(D + "cu18-claude-refused-inside-kheira.md", "Fix card proposal"),
   steps=["Why (VERIFIED by the orchestrator, Ryzen, Kheira 1.4.1, 21 Dec). (1) Welcome: signed in, Claude Max, Claude Code 2.1.351. (2) Kheira chat with claude-opus-5-5 (plain) AND claude-opus-5-5[1m] is refused every turn, even 'Reply READY', with 'Claude says \
this needs extra usage or a billing change on your plan' (aux/packages/agent-runtime/src/errors.ts claudePlanStop L383-L400: HTTP 402 OR raw text /extra usage/i); raw upstream text is NOT in trellis-aux.log or ledger turn_outcome (failed, tokens 0). (3) The SAME claude.exe, run by Windows user winuser over ssh with exactly \
the bridge flags (core/internal/claudebridge/claudebridge.go L246-254), answers OK for both ids, effort low/medium/high; rate_limit_event: five_hour 0.18, seven_day 0.05, allowed, overageStatus rejected, overageDisabledReason out_of_credits, isUsingOverage false. Plan healthy; flags and effort ruled out. \
(4) The ledger shows Claude answered through Kheira 19 Dec 12:00-17:59Z (94 usage rows, claude-opus-5-5[1m], agents overlord, overlord-assist, overlord-plan; prompts to 27.8k tokens); 'fleet/missions' refusals with that sentence from 19 Dec 16:46Z; 0 Claude rows on 20 Dec. (5) Service TrellisBoot runs as LocalSystem; the core starts claude.exe; agents run as per-agent OS users; the cu17b model list works. \
NOT KNOWN: which Windows account, HOME and credentials the core's claude.exe really uses vs winuser (same Claude Max login?); the raw upstream error the bridge receives; what changed on 19 Dec near 16:46Z. DO NOT BUILD: no product file, setting or fix. " +
          TR("trail callers claudePlanStop", "trail skeleton core/internal/claudebridge/claudebridge.go"),
          "Step 1, reproduce first (Ryzen read-only over ssh; tell the orchestrator on topic 27249 before and after; install, restart, model change NOTHING; effibit01 never). Send 'Reply READY' through Kheira once; quote the refusal. Ryzen's model is Claude Opus 5.5 (Cheng chose it in Welcome): note it first, leave it exactly so.",
          "Step 2, who runs claude.exe. Read-only: TrellisBoot's account and environment (sc qc; no secret quoted), owner and command line of the claude.exe the core starts, its USERPROFILE/HOME, the credentials file it reads (path, modified time; never a token), the same for winuser. Same Claude Max login or not? Quote each line.",
          "Step 3, the raw refusal, ONE capture. Run claude.exe as the core does (account and environment of step 2, the bridge's flags, one turn); keep stdout NDJSON and stderr: status, error body, rate_limit_event, resetsAt. Save under " + D + "cu18/ (no token, no personal data). If it needs a code change, STOP and say why.",
          "Step 4, what changed near 19 Dec 16:46Z: Claude Code update time and version, sign-in file times, plan or extra-usage change visible on disk, Kheira restarts or installs. Quote each or NOT KNOWN.",
          "Step 5, write " + D + "cu18-claude-refused-inside-kheira.md: '## Evidence' (each claim VERIFIED / NOT KNOWN / GUESS with the quoted line), '## Verdict' (ONE cause, PROVEN or NOT PROVEN, what would prove it), '## Fix card proposal': only fixes the evidence proves; may say 'no code fix: owner plan setting' with the exact setting. Do not create it."],
   test="none (diagnosis); one refused turn reproduced, core vs winuser account quoted, raw upstream error quoted",
   out="product code, test or setting change; Ryzen's model; install or restart; printing a token; effibit01; creating the fix card."),

 C(key="cu19", kind="fix", who="t3-claude", pts=5, wave=17, tier="complex", after=["cu18", "cu19b"], go=GO190,
   title="v1.4.0 cu19: send Claude its tools the way Hermes does (mcp__ prefix) and show the real refusal reason",
   owns=["core/internal/claudebridge/*.go", "core/internal/claudebridge/testdata/**", AR + "errors.ts", AR + "errors_e1.test.ts",
         AR + "model_call.ts", D + "cu19/**", LEARN],
   accept="bash /home/ngom/trellis-demo/ryzen-test.sh . go && " + ACC("agent-runtime"),
   steps=["Why (VERIFIED: " + D + "cu18-claude-refused-inside-kheira.md E5-E7; orchestrator, Ryzen, Kheira 1.4.1). Anthropic refuses with API 400 'Third-party apps now draw from your extra usage, not your plan limits' when the request offers skills_list + skill_view + skill_manage together under BARE names; plan healthy. Kheira shows 'needs extra usage or a billing change on your plan' (claudePlanStop, errors.ts L383-L400, matches /extra usage/i); the raw text never reaches trellis-aux.log (E9). \
Hermes passes: ~/.hermes/plugins/claude-subscription-directsdk-experimental/directsdk.py PREFIX='mcp__hermes__' (L165); each tool sent as PREFIX+name in body['tools'] (L515) and advertised by an inert MCP server (inert_mcp.py, tools.json, L1146-1152); replies mapped back (offered_tool_name L583-L593, L1439); history tool_use names prefixed (L329). Kheira's bridge (claudebridge.go) forwards tools untouched as CLAUDE_CODE_EXTRA_BODY (L188-L224), empty --mcp-config (L246-L250); \
LIVE TEST (claude.exe 2.1.351, Ryzen, bridge flags, " + D + "cu18/capture.mjs, 3 dummy tools): bare names REFUSED, mcp__hermes__ names answered READY. Linux claude 2.1.346 accepted bare names (rule not everywhere, may change). NOT PROVEN: prefix alone suffices with the real 26 tools and a tool round trip; manifest needed or not; why since 19 Dec. \
" + TR("trail skeleton core/internal/claudebridge/claudebridge.go", "trail callers claudePlanStop"),
          "Step 0, REUSE: read directsdk.py and inert_mcp.py (lines above); name in " + D + "cu19/README.md what you PORT. No other design.",
          "Step 1, REPRODUCE read-only on Ryzen first (tell the orchestrator on topic 27249 before and after; change nothing; effibit01 never). With " + D + "cu18/capture.mjs and the bridge's request shape, send 'Reply READY' with the REAL 26 tools, 3 variants: (a) bare, (b) prefix only, (c) prefix + inert MCP manifest. Quote each in " + D + "cu19/ (no token or prompt). If NEITHER prefixed variant is answered, STOP and report: no guessing.",
          "Step 2, tests FIRST, red on main, quote the red run. Go, new core/internal/claudebridge/bridge_prefix_test.go: (1) the request's tools reach Claude as mcp__<server>__<name>; (2) history tool_use/tool_result names are prefixed; (3) a reply's tool_use name loses the prefix, so the agent runtime sees the bare name. TS, errors_e1.test.ts (exists): (4) a 400 'Third-party apps now draw...' gets its own owner sentence: 'Anthropic counts this request as a third-party app and bills it to extra usage, it is not a plan limit; add extra usage credit at claude.ai/settings/usage or pick another model; Kheira stopped and did not switch'; (5) 402 and plain extra-usage wording unchanged; (6) the raw refusal (cut to 500, no token) lands in a line trellis-aux.log keeps: the test names the sink; if agent-runtime stderr is not that sink, STOP and name the file that must change.",
          "Step 3, build. Bridge: prefix every offered tool, per-request reversible map for history and replies; manifest only if step 1 needs it. errors.ts: claudePlanStop branch for /third-party apps/i before the generic extra-usage one; raw line via the sink the test names. Same tools, no model change, fallback, retry.",
          "Step 4, run the accept, quote green; README.md says VERIFIED vs guess. LIVE GATE after the next install (the orchestrator installs): on Ryzen with Claude Opus 5.5 selected, 'Reply READY' answers AND one real tool round trip works (a chat turn reading a Welcome page), model proven by the ledger as scripts/model-gate does. Still refused = not done."],
   test="the six tests of step 2 (red on main); the step 1 quotes",
   out="which tools are offered; model, effort, plan; fallback, retry; install or live proof; effibit01."),

 C(key="cu19b", kind="fix", who="t3-agy", lane_fixed=True, pts=3, wave=16, tier="normal", after=["cu18"], go=GO190B,
   title="v1.4.0 cu19b: say the real reason when Claude refuses a third-party app, and keep the raw refusal in the log",
   owns=[AR + "errors.ts", AR + "errors_e1.test.ts", AR + "model_call.ts", "core/cmd/trellis-boot/main.go",
         "core/cmd/trellis-boot/main_test.go", "core/cmd/trellis-boot/install_test.go", D + "cu19b/**", LEARN],
   accept="bash /home/ngom/trellis-demo/ryzen-test.sh . go && " + ACC("agent-runtime"),
   steps=["Why (VERIFIED: " + D + "cu18-claude-refused-inside-kheira.md E5, E9). Claude's raw answer is API 400 'Third-party apps now draw from your extra usage, not your plan limits'. claudePlanStop (" + AR + "errors.ts L383-L400) matches /extra usage/i and tells the owner Claude 'needs extra usage or a billing change on your plan': that sends the owner to a plan that is healthy. The raw text never reaches trellis-aux.log. \
The first cu19 builder (branch sf/trellis-harness/t_28ac749a, commits 9929d134 red, 66a1a870 green, 78d01a54) already wrote the errors.ts branch and tests 4 and 5 of errors_e1.test.ts; its docs/v1.4.0/cu19/README.md says why the log line is not done: the agent's stderr is not trellis-aux.log; the file that must change is core/cmd/trellis-boot/main.go (case \"install\" drops --log from the service command), and even then the line lands in logs/boot.log, not trellis-aux.log. \
NOT PROVEN: that extra usage credit makes Claude answer. This card changes MESSAGE and LOG only. \
" + TR("trail callers claudePlanStop", "trail skeleton core/cmd/trellis-boot/main.go"),
          "Step 0, REUSE: git show 9929d134 66a1a870 78d01a54 (read only). Copy what you need into this card's files. Do NOT cherry-pick: that branch also touches files other cards own. Check every owned path with git ls-files. Name in " + D + "cu19b/README.md what you copied.",
          "Step 1, tests FIRST, red on main, quote the red run. errors_e1.test.ts: (1) the 400 'Third-party apps now draw...' (plain and [1m] model) gives exactly: 'Anthropic counts this request as a third-party app and bills it to extra usage, it is not a plan limit; add extra usage credit at claude.ai/settings/usage or pick another model; Kheira stopped and did not switch'; (2) the 402 and the plain extra-usage wording are unchanged; (3) other providers' wording is unchanged; (4) the raw refusal text is cut to 500 characters and no token (sk-ant-..., Bearer ...) reaches any line a log file keeps; the test names the file. Go, main_test.go or install_test.go: (5) 'trellis-boot install --log <path>' puts --log <path> in the service command, as it does --state-dir.",
          "Step 2, build. errors.ts: claudePlanStop branch for /third-party apps/i BEFORE the generic extra-usage one (reuse 66a1a870). model_call.ts: write the raw refusal line (cut to 500, token removed) where the test names. main.go: case install copies --log. Say in README.md which file the line lands in (logs/boot.log with --log, per the cu19 README) and that it shows only after a later install; if the owner needs it in trellis-aux.log, say that is a larger change and do not do it.",
          "Step 3, run the accept (ryzen-test.sh . go; agent-runtime): quote red then green. Write " + D + "cu19b/README.md: VERIFIED vs guess. LIVE GATE after a later install (the orchestrator installs, never the builder): one refused Claude turn on Ryzen shows the new sentence in the app and the raw line in the log. Still the old sentence = not done."],
   test="the five tests of step 1 (red on main; the test for the log names the file); quote the red and green runs",
   out="NO change to which tools Claude is offered; NO renaming or prefixing of tool names (no mcp__ prefix, no inert MCP manifest). The first builder of cu19 declined the rename because it would hide from Anthropic that Kheira is a third-party app, to avoid that billing, and the orchestrator agreed; that decision is the owner's, not this card's. Also: model, effort, plan; fallback, retry; claudebridge.go; making Claude answer; install or live proof; effibit01; Ryzen installs."),
 C(key="cu20", kind="diagnosis", who="t3-claude", pts=3, wave=18, tier="normal", after=["cu19"], go=GO200, diag=DIAG17,
   title="v1.4.0 cu20: diagnose why the Ryzen desktop-app test never reaches a model (close, second open, Paint, program id)",
   owns=[D + "cu20-desktop-open-close-diagnose.md", D + "cu20/**", LEARN],
   accept=DOCACC(D + "cu20-desktop-open-close-diagnose.md", "Fix card proposal"),
   steps=["Why (VERIFIED by the orchestrator, 21 Dec, Ryzen, Kheira 1.4.2; runs ~/.cache/regress-desktop/20261221T11*, write-up ~/kheira-test-results/20261221T1057Z_v1.4.2_deepseek_deepseek-v4_1-flash-1214_tee/ANALYSIS-why-not-working.md). "
          "(1) scripts/regress-desktop made 0 model calls in EVERY run since 20 Dec, Claude Opus 5.5 runs included, so neither model is measured. "
          "(2) close-app answers 501 'Close it on the machine; Kheira does not close desktop apps yet' (aux/packages/mission/src/openapp/minion.ts, since 1 Dec), so every app the test opens stays open and the next request finds a leftover window. "
          "(3) driver.py line 305 reads pid at the top of the open-app answer; the real one has window.pid. "
          "(4) Paint: open-app 502 'mspaint.exe is not on this machine'. (5) Notepad opens holding the unsaved '*cu2-np.txt' tab. (6) Google Earth and Excel: first open ok, later opens 502 'no window appeared in 15 s' or the window never shows in the pane list, processes running. "
          "NOT KNOWN (GUESS only): why (5) and (6) happen. DO NOT BUILD. " + TR("trail callers DESKTOP_CLOSE_MESSAGE", "trail skeleton scripts/regress-desktop/driver.py"),
          "Step 1, read the code, no run. What can Kheira do today to close, reuse or find an existing desktop window (open-app route, desktop pane, helper verbs, pane list)? Quote file and line; say what a close would need.",
          "Step 2, Ryzen read-only apart from the apps below; tell the orchestrator on topic 27249 before and after; no install, restart or model change; effibit01 never; no lock or unlock. Start from a clean desktop: you may close only Notepad, Calculator, Excel and Google Earth Pro windows already open (they were left by the orchestrator's test). Then ONE app at a time, open it twice through open-app, saving each raw answer plus process and window lists before and after: Notepad (is '*cu2-np.txt' restored by Windows? tab state files by name and time only), Calculator, Google Earth Pro, Excel, and Paint (Get-AppxPackage, where mspaint.exe resolves, which lookup open-app uses).",
          "Step 3, the test script against reality. List every place scripts/regress-desktop/driver.py assumes a reply shape or a behaviour (pid, close, window list, leftover check) and compare each with a real raw reply you saved; quote the line of driver.py and the real reply side by side. Include whether any run on any version ever got a model call.",
          "Step 4, write " + D + "cu20-desktop-open-close-diagnose.md: '## Evidence' (each claim VERIFIED / NOT KNOWN / GUESS with the quoted line), '## Verdict' (per cause PROVEN or NOT PROVEN and what would prove it), '## Fix card proposal' (smallest cards that make the desktop test reach a model: test-only versus a Kheira close/reuse feature, each with owns and cost; the owner decides; do not create them). Raw replies under " + D + "cu20/"],
   test="none (diagnosis); raw open-app answers for the five apps, before/after process and window lists, and the driver.py versus real reply table quoted",
   out="any product file, test or setting change; install or restart; Ryzen's model; lock or unlock; effibit01; fleet-wide actions; creating the fix cards."),

 C(key="cu21", kind="fix", who="t3-claude", pts=5, wave=19, after=["cu20"], go=GO21,
   title="v1.4.0 cu21: make the Ryzen desktop test match what Ryzen really answers, so a model is reached",
   owns=["scripts/regress-desktop/driver.py", "scripts/regress-desktop/remote.sh", "scripts/regress-desktop/run.sh", "scripts/regress-desktop/analyse.py",
         "scripts/regress-desktop/selftest.py", "scripts/regress-desktop/selftest_apps.py", "scripts/regress-desktop/requests.tsv",
         "scripts/regress-desktop/requests_apps.tsv", "scripts/regress-desktop/README.md", "scripts/regress-desktop/testdata/**", D + "cu21/**", LEARN],
   accept="python3 -I scripts/regress-desktop/selftest.py && python3 -I scripts/regress-desktop/selftest_apps.py && echo accept-ok",
   steps=["Why (VERIFIED, " + D + "cu20-desktop-open-close-diagnose.md, Evidence C rows 1-11): the test's fake node answers differently from Ryzen, so the self-test is green while every live request ends before the chat. Read that file's 'Fix card proposal', card A: it is this card.",
          "Tests FIRST, red on main (quote the red run). Copy the raw replies of " + D + "cu20/ (open-app answers, the 501 close, the 502s, pane rows, the consent ask, the chat message keys) into scripts/regress-desktop/testdata/real-*.json and make the fake node serve exactly those. Red: (1) the program id comes from window.pid; (2) the ask 'I need your approval to do this: Let Kheira use EXCEL?' is approved; (3) the Earth pane app 'desktop:google earth pro' matches; (4) a 501 close never ends a request as 'refused'; (5) Excel's start-up window is replaced by the real window found by program id; (6) model calls read 'not measured', never 0.",
          "Build, test files only: (a) the three reads of step 2 (pid, consent text, Earth id). (b) Stop calling close-app; add remote.sh close <handle> <pid> that sends UI Automation Close() only to window handles this test opened (opened.json), a window that asks to save is reported, never saved. (c) FIRST, before any request of a run (owner, 21 Dec): force-close Notepad, Calculator, Excel, Google Earth Pro and Paint on Ryzen (remote.sh, Stop-Process by name; print what was open; fail the run if one stays), same as the orchestrator's ryzen_force_close.sh; Notepad's restored '*cu2-np.txt' is blanked by the blank step. (d) After open-app find the window by program id, never a second open in one request. (e) Paint: the preflight uses the lookup open-app uses and STOPS with a plain reason (cu23 fixes Paint). (f) analyse.py prints 'model calls: not measured' and counts chat turns.",
          "Run the accept, quote red then green. Live gate (the orchestrator, Ryzen, no install needed): run.sh --set desktop and --set apps; pass = chat-sends equals the request count for Notepad, Calculator, Google Earth and Excel, and none of those apps is left open."],
   test="the six red checks of step 2 on the real replies, red on main, green after; selftest.py and selftest_apps.py pass",
   out="any Kheira product file; install; Paint opening (cu23); a real Kheira close (cu24, cu25); effibit01; lock or unlock."),
 C(key="cu22", kind="fix", who="t3-claude", pts=5, wave=19, after=["cu20"], go=GO22,
   title="v1.4.0 cu22: opening a one-copy app again reuses its window; Excel uses its real window",
   owns=["aux/packages/pane/src/desktop/helper/uia-helper.ps1", "aux/packages/pane/src/desktop/helper.test.ts", "aux/packages/pane/src/desktop/node.ts",
         "aux/packages/pane/src/desktop/node.test.ts", D + "cu22/**", LEARN],
   accept=ACC("pane"),
   steps=["Why (VERIFIED, " + D + "cu20-desktop-open-close-diagnose.md Evidence B3, B4): a second launch of Google Earth or Excel makes no new window, uia-helper.ps1 LaunchApp (about lines 555-600) accepts only a NEW window, so open-app answers 502 'no window appeared in 15 s'; Excel's answer names its start-up window 'Opening - Excel', gone within seconds. NOT PROVEN: that reuse fixes the owner's real second open (the live check proves it). " + TR("trail skeleton aux/packages/pane/src/desktop/helper/uia-helper.ps1", "trail callers LaunchApp"),
          "Tests FIRST, red on main (quote the red run), in helper.test.ts and node.test.ts with the fake helper: (1) launching an app whose process is already running and makes no new window answers with that process's existing top-level window, flagged as reused; (2) an app whose start-up window disappears (Excel) is answered with its real main window, found by program id after the start-up window is gone; (3) a window that belongs to another program or user is never returned; (4) the refused-app rule (shells and system tools) is unchanged.",
          "Build to make them green; change nothing else. Run the accept (ryzen-test.sh . pane), quote red then green. Live gate after a later install (the orchestrator installs, never the builder): open Google Earth and Excel twice each through open-app on Ryzen; the second answers 200 with the same window."],
   test="the four checks of step 2, red on main, green after",
   out="closing windows (cu24, cu25); Paint (cu23); install; the desktop test files (cu21); effibit01."),
 C(key="cu23", kind="fix", who="t3-claude", pts=3, wave=20, after=["cu22"], go=GO23,
   title="v1.4.0 cu23: Paint opens through open-app (Store alias lookup)",
   owns=["aux/packages/pane/src/desktop/launch.ts", "aux/packages/pane/src/desktop/launch.test.ts", "aux/packages/pane/src/desktop/helper/uia-helper.ps1",
         "aux/packages/pane/src/desktop/helper.test.ts", D + "cu23/**", LEARN],
   accept=ACC("pane"),
   steps=["Why (VERIFIED, " + D + "cu20-desktop-open-close-diagnose.md Evidence B5): Paint is installed (Store app, alias in the per-user WindowsApps folder, Microsoft.Paint_8wekyb3d8bbwe!App) but LaunchApp looks only in System32 and the Windows folder (uia-helper.ps1 about lines 565-572), so open-app answers 502 'mspaint.exe is not on this machine'. NOT PROVEN: that Paint opens once the lookup is widened (the live check proves it). " + TR("trail skeleton aux/packages/pane/src/desktop/launch.ts"),
          "Tests FIRST, red on main: (1) a built-in app not found in the two Windows folders is looked up in the current user's app-alias folder (%LOCALAPPDATA%\\Microsoft\\WindowsApps) and, if absent there, started by its Store app id; (2) only apps already on the allowed list use this lookup; (3) shells, system tools and every name the refused list holds stay refused; (4) a name that is on no list still answers 'is not on this machine'.",
          "Build to green; run the accept (ryzen-test.sh . pane), quote red then green. Live gate after a later install (orchestrator): one open-app Paint on Ryzen answers 200 with a Paint window."],
   test="the four checks of step 2, red on main, green after",
   out="closing windows; reuse of windows (cu22); install; the desktop test files; effibit01."),
 C(key="cu24", kind="fix", who="t3-claude", pts=5, wave=21, after=["cu23"], go=GO24,
   title="v1.4.0 cu24: the desktop helper can close a window Kheira opened (part 1 of 2, helper verb)",
   owns=["aux/packages/pane/src/desktop/helper/uia-helper.ps1", "aux/packages/pane/src/desktop/helper.ts", "aux/packages/pane/src/desktop/helper.test.ts",
         "aux/packages/pane/src/desktop/types.ts", "aux/packages/pane/src/desktop/fake.ts", D + "cu24/**", LEARN],
   accept=ACC("pane"),
   steps=["Why (VERIFIED, " + D + "cu20-desktop-open-close-diagnose.md B6): close-app answers 501 'Kheira does not close desktop apps yet' by design since 1 Dec; apps Kheira opens stay open. This card adds only the helper's verb; cu25 wires the route. " + TR("trail skeleton aux/packages/pane/src/desktop/helper.ts", "trail skeleton aux/packages/pane/src/desktop/helper/uia-helper.ps1"),
          "Tests FIRST, red on main (fake helper, fake.ts): (1) a 'close' verb takes a window handle and its program id and closes that window through UI Automation (WindowPattern.Close); (2) a window whose program id does not match the handle is refused; (3) an app that answers with a save prompt is reported as 'asks to save', the helper never clicks Save or Don't save, the window stays open; (4) a window already gone answers 'already closed'; (5) the refused-app list applies to close as to launch.",
          "Build to green; run the accept (ryzen-test.sh . pane), quote red then green. Notepad's restored tab and Excel's save question are Windows and Office behaviour: report, never decide for the owner. Live gate after cu25 and a later install (orchestrator)."],
   test="the five checks of step 2, red on main, green after",
   out="the close-app web route and messages (cu25); install; reuse of windows (cu22); Paint (cu23); effibit01."),
 C(key="cu25", kind="fix", who="t3-claude", pts=3, wave=22, after=["cu24"], go=GO25,
   title="v1.4.0 cu25: close-app closes a desktop window Kheira opened (part 2 of 2, route and messages)",
   owns=["aux/packages/mission/src/openapp/minion.ts", "aux/packages/mission/src/openapp/service.ts", "aux/packages/mission/src/openapp/service.test.ts",
         "aux/packages/mission/src/openapp/kheira_names.test.ts", "aux/packages/mission/src/openapp/desktop.test.ts", "aux/packages/aux-node/src/wire_ui_minion.ts",
         "aux/packages/aux-node/src/r81_open_desktop.test.ts", "aux/packages/pane/src/desktop/node.ts", "aux/packages/pane/src/desktop/node.test.ts", D + "cu25/**", LEARN],
   accept=ACC("mission", "pane", "aux-node"),
   steps=["Why (VERIFIED, " + D + "cu20-desktop-open-close-diagnose.md B6, D): DESKTOP_CLOSE_MESSAGE in minion.ts and tests pin 'Close it on the machine; Kheira does not close desktop apps yet' (desktop.test.ts, r81_open_desktop.test.ts, kheira_names.test.ts, service.ts). cu24 gave the helper a close verb. " + TR("trail callers DESKTOP_CLOSE_MESSAGE", "trail skeleton aux/packages/mission/src/openapp/service.ts"),
          "Tests FIRST, red on main: (1) close-app on a desktop pane that Kheira opened calls the helper close and answers 200 when closed; (2) a desktop pane Kheira did NOT open (the owner's own window) is refused with a plain reason; (3) 'asks to save' from the helper is answered as that, the window stays open; (4) browser and minion page close-app is unchanged. Change the tests that pin the old 501 sentence on purpose and say so in the handoff.",
          "Build to green; run the accept (ryzen-test.sh . mission pane aux-node), quote red then green. Live gate after a later install (orchestrator): open Calculator, close it through close-app on Ryzen."],
   test="the four checks of step 2, red on main, green after",
   out="the helper verb (cu24); reuse of windows (cu22); Paint (cu23); install; effibit01."),
 C(key="cu26", kind="design", who="chiefengineer", pts=3, wave=19, after=["cu20"], go=GO26,
   title="v1.4.0 cu26 design: Kheira's computer use code against Hermes's computer_use code, and why Hermes works",
   owns=[D + "cu26-hermes-vs-kheira-computer-use.md", LEARN],
   accept=DOCACC(D + "cu26-hermes-vs-kheira-computer-use.md"),
   steps=["Why. Cheng 21 Dec: 'Why is it work for hermes and not for kheira'. VERIFIED: Hermes's computer_use (/home/ngom/.hermes/hermes-agent/tools/computer_use/: schema.py, tool.py, cua_backend_*.py, permissions.py) drives the desktop through cua-driver (macOS, Windows, Linux; /home/ngom/.local/bin/cua-driver on this box); Kheira's is its own build on a PowerShell UI Automation helper (aux/packages/pane/src/desktop/, mission/src/openapp/; design " + D + "cu0-computer-use-design.md; Cheng Q1 'build our own'). NOT KNOWN: where Hermes's computer use has really worked (which OS, which apps), and whether it works on a Windows desktop at all. Do not assume. " + TR("trail map", "trail skeleton aux/packages/pane/src/desktop/node.ts"),
          "Step 1, Hermes side, read only. Per action (open or focus an app, window list, capture, click, type, key, scroll, close, wait for a window): which function, which driver call, how it finds a window, how it handles a second open and a close, what it returns to the model, its error codes. Quote file and line. Where it has been run in this fleet: session history or logs, quoted; otherwise NOT KNOWN.",
          "Step 2, Kheira side, same table, from the code and from " + D + "cu20-desktop-open-close-diagnose.md (VERIFIED causes there are not to be re-argued, only compared).",
          "Step 3, write " + D + "cu26-hermes-vs-kheira-computer-use.md: '## 1. Question', '## Evidence' (the two tables side by side, each cell with file:line, VERIFIED / NOT KNOWN), '## Options' (what Kheira could take over from Hermes: the vocabulary, the verdict ladder, Cua Driver itself side by side as design Q2 allowed; each with cost, risk, rollback), '## Verdict' (why it works there and not here, PROVEN or NOT PROVEN with what would prove it; OWNER DECIDES where open), '## Cards' (build cards in the form of scripts/v140_cards.py, not created)."],
   test="none (design); the two tables, every cell sourced",
   out="any product change; a Cua Driver install on Ryzen (design Q2: only on the orchestrator's report); effibit01; creating the cards."),

 C(key="cu27", kind="fix", who="t3-claude", pts=5, wave=23, after=["cu25"], go=GO27,
   title="v1.4.0 cu27: desktop tools act on one exact window (Hermes's target rule) and say the next step",
   owns=["aux/packages/pane/src/desktop/driver.ts", "aux/packages/pane/src/desktop/driver.test.ts", "aux/packages/pane/src/desktop/snapshot.ts",
         "aux/packages/pane/src/desktop/types.ts", "aux/packages/tools/src/app_op.ts", "aux/packages/tools/src/app_op.test.ts", "aux/packages/aux-node/src/panes.ts", "aux/packages/aux-node/src/panes.test.ts", D + "cu27/**", LEARN],
   accept=ACC("pane", "tools"),
   steps=["Why (VERIFIED, " + D + "cu26-hermes-vs-kheira-computer-use.md Evidence E2 rows 'Focus' and 'Two matching windows'): the model can name a window only by title/class/process (app_op.ts windowSchema) and DesktopDriver.pick takes matchWindow(...)[0] (driver.ts pick); Ryzen has two Calculator windows with one title and one pid (cu20 B2). Hermes acts only on the exact pid+window_id of the last capture and refuses others (input_target_mismatch). NOT PROVEN: that a model ever acted on the wrong window. " + TR("trail skeleton aux/packages/pane/src/desktop/driver.ts", "trail callers matchWindow", "trail skeleton aux/packages/tools/src/app_op.ts"),
          "Tests FIRST, red on main (quote the red run), with the fake layer: (1) desktop_snapshot's answer carries the window handle; (2) window {handle} matches only that window, even when another has the same title and pid; (3) a query matching two windows answers uia_ambiguous_window listing both handles and processes, titles redacted, and acts on neither; (4) a query matching one window works as today; (5) every desktop_act answer has next = done | look_again | escalate and one hint (delivered -> look_again; route_refused -> escalate; screenshot_required -> look_again); (6) the old computer_use-off desktop_act (pattern verbs only) still works with a query.",
          "Build to green; change nothing else (no helper, no open-app, no close-app). Run the accept (ryzen-test.sh . pane tools), quote red then green. Live gate after a later install (orchestrator, owner's yes): two Calculators open, a chat request names one by handle; read back which changed."],
   test="the six checks of step 2, red on main, green after",
   out="open-app, close-app, the helper (cu22-cu25); renaming the tools; Cua Driver (cu15); install; effibit01."),

 C(key="cu28", kind="diagnosis", who="t3-claude", pts=3, wave=24, tier="normal", after=["cu27"], go=GO28, diag=DIAG17,
   title="v1.4.0 cu28: diagnose why open-app cannot open Blender, and write the live checklist of every way a program is named",
   owns=[D + "cu28-open-app-names-diagnose.md", D + "cu28/**", LEARN],
   accept=DOCACC(D + "cu28-open-app-names-diagnose.md", "Fix card proposal"),
   steps=["Why (VERIFIED by the orchestrator, 22 Dec, Ryzen, Kheira 1.4.3; Blender 5.3.1 installed at C:/Program Files/Blender Foundation/Blender 5.3, 3.5.0 uninstalled). POST /mission/api/missions/_none/open-app {node_id:overlord, desktop_app:X}: X='Blender' -> 502 uia_no_window 'started, but no window appeared in 15 s', and NO blender process appeared on Ryzen during 28 s (polled every 0.7 s); X='Blender 5.3' -> 502 uia_failed 'found no app called Blender 5.3. Closest in the Start menu: Blender 3.5, Blend for Visual Studio 2022, Calendar, Ledger Wallet, Claude' (3.5 was already uninstalled); X='C:/Program Files/.../blender.exe' -> 502 'A program to start must be a .exe file'. Windows' own Get-StartApps over ssh lists only 'Blender 5.3'. blender.exe --version runs (5.3.1). "
          "NOT KNOWN (GUESS only): why the helper's Start menu list differs from Get-StartApps, and why a started app produced no process. DO NOT BUILD. " + TR("trail skeleton aux/packages/pane/src/desktop/launch.ts", "trail callers resolveDesktopApp", "trail callers launchDesktopApp"),
          "Step 1, read the code, no run: every way an owner can name a program (plain name, exact Start menu name, name with version, exe file name, full path, App Paths entry, two matches, no match) and what open-app does for each; quote file and line. Cheng says full path and name are basic: say which of them work today, with the test that proves it or 'no test'.",
          "Step 2, Ryzen, tell the orchestrator on topic 27249 before and after; no install, restart or model change; effibit01 never; no lock or unlock; force-close Blender first and after (owner rule). Reproduce each of the three answers above and save the raw reply; find where the helper's list comes from (which user, which session, which Start menu folders) and compare it with Get-StartApps run in that same session; find what 'started' means for 'Blender' (which AppID, which process, which exit). Do the same for Notepad, Calculator, Google Earth Pro and Excel by plain name, exact name and (where allowed) path, so the table covers apps that work too.",
          "Step 3, write " + D + "cu28-open-app-names-diagnose.md: '## Evidence' (each claim VERIFIED / NOT KNOWN / GUESS with the quoted reply or line), '## Verdict' (per cause PROVEN or NOT PROVEN), '## Live checklist' (a table: every naming form x app x expected answer, to become scripts/regress-desktop checks and a unit-test list), '## Fix card proposal' (smallest cards, owns, cost; the owner decides; do not create them). Raw replies in " + D + "cu28/."],
   test="none (diagnosis); raw open-app answers for every naming form and the live checklist table",
   out="any fix, install, Paint, effibit01."),

 C(key="cu29", kind="fix", who="t3-claude", pts=5, wave=25, tier="complex", after=["cu28"], go=GO29,
   title="v1.4.0 cu29: open-app finds a program by name, exe name and full path, even when Windows' Start list is stale",
   owns=["aux/packages/pane/src/desktop/launch.ts", "aux/packages/pane/src/desktop/launch.test.ts", "aux/packages/pane/src/desktop/helper/uia-helper.ps1",
         "aux/packages/pane/src/desktop/helper.test.ts", D + "cu29/**", LEARN],
   accept=ACC("pane"),
   steps=["Why (VERIFIED, " + D + "cu28-open-app-names-diagnose.md Evidence B1-B4): (1) the helper's Start list is Get-StartApps in the owner's session and that session's Windows list is stale (Blender 3.5 uninstalled but listed, 5.3 installed but missing), so 'Blender' starts a missing program and 'Blender 5.3' is not found; (2) an unquoted full path with a space is cut at the first space (launch.ts splitCommandLine), so C:\\Program Files\\...\\blender.exe is refused; (3) exe names (blender.exe, excel.exe) are only searched as Start menu NAMES; (4) a path to a Store app stub (calc.exe) starts the app but finds no window. NOT PROVEN: why the Windows list is stale (cu28 V6). " + TR("trail skeleton aux/packages/pane/src/desktop/launch.ts"),
          "Tests FIRST, red on main (quote the red run): the checklist rows nf01 nf02 nf04 nf05 nf06 nf07 nf08 nf10 nf11 nf18 nf29 nf34 of " + D + "cu28-open-app-names-diagnose.md, each with the typed text from the table and a list that holds the awkward case (a stale entry whose program is gone; a program missing from Get-StartApps but present as a Start menu shortcut file; a quoted and an unquoted path with spaces; a window of a Store app started from its stub). Rows marked 'keep' get a test only if the table says 'add'.",
          "Build to green: (a) an unquoted text that starts with a drive letter and ends in .exe is ONE path (the quoted form and arguments keep working); (b) the helper's apps list adds the shortcut files of both Start menu folders (per-user and common, read as files, not through the shell cache) and drops an entry whose program file is missing, so the list is right even when the shell's is not; (c) a typed name ending in .exe matches the program file of a list entry, and an App Paths entry; (d) a path launch of a Store app stub finds the app's window by the program that opened it; (e) an explorer-owned window that appears after an AppID start is reported with its own words, and 'administrator rights' is said only when the elevated check says so. Never answer a shell question for the owner, never Yes.",
          "Run the accept (ryzen-test.sh . pane), quote red then green. Live gate after a later install (orchestrator, owner's yes): scripts/regress-desktop apps checks nf01 nf02 nf05 nf10 nf11 nf12 nf18 on Ryzen with Blender 5.3 installed, Blender and the other apps force-closed first and after; every nf row of the checklist 'Expected' column holds."],
   test="the twelve checks of step 2, red on main, green after; the live gate rows",
   out="any shell restart or sign-out; a Windows setting; install; Paint; the desktop test files of cu21; effibit01."),

 C(key="cu31", kind="fix", who="t3-agy", pts=2, wave=26, tier="simple", after=["cu29", "cu21"], go=GO31,
   title="v1.4.0 cu31: the live apps test checks every way a program is named (checklist rows nf01-nf34)",
   owns=["scripts/regress-desktop/driver.py", "scripts/regress-desktop/README.md", D + "cu31/**", LEARN],
   accept=DOCACC(D + "cu31/README.md", "nf"),
   steps=["Why (VERIFIED, " + D + "cu28-open-app-names-diagnose.md '## Live checklist'): the live test never typed a program the way an owner does, so Blender's name and path both failed unseen, and Paint passes unit tests (cu23) but open-app still cannot find it live (22 Dec). " + TR("trail skeleton scripts/regress-desktop/driver.py"),
          "Add checks nf01 to nf34 to the apps set of scripts/regress-desktop: each types the exact text of its row, expects the answer in the 'Expected' column, force-closes the app before and after (owner rule), and reports a row as PASS or FAIL with the raw reply. Add Paint by plain name, 'mspaint.exe' and its full path as three more rows. Change nothing in product code.",
          "Prove it on the real node: run the new rows once against Ryzen 1.4.3 (before cu29 is installed) and save the raw output in " + D + "cu31/; rows the checklist marks 'today 502' must show FAIL there, which proves the test can fail. Write " + D + "cu31/README.md with the pass/fail table (include the word nf in it)."],
   test="the new rows run live on Ryzen: known-broken rows FAIL, known-good rows PASS; raw output saved",
   out="product code, install, effibit01."),

 C(key="cu32", kind="diagnosis", who="t3-claude", pts=3, wave=27, tier="normal", after=["cu28"], go=GO32, diag=DIAG17,
   title="v1.4.0 cu32: diagnose four repeat failures of the 1.4.3 full test from saved runs (G2, Notepad, Excel, 2nd model)",
   owns=[D + "cu32-fulltest-143-repeats-diagnose.md", D + "cu32/**", LEARN],
   accept=DOCACC(D + "cu32-fulltest-143-repeats-diagnose.md", "Fix card proposal"),
   steps=["Why (VERIFIED, saved runs, no new run needed): ~/kheira-test-results/20261222T0436Z_v1.4.3_deepseek_deepseek-v4_1-flash-1214_tee/ (summary.md, meta.json, mission-cards/, desktop-apps/), ~/kheira-test-results/planning-cards-rate-20261222/rate.txt, ~/kheira-test-results/cu-after-cu21-20261222/, ~/.cache/regress-desktop/*, ~/.cache/mission-cards-ryzen/*. "
          "(1) Planning as cards on DeepSeek 1214 blocked with 'G2 The page shows the reported result ... is not in any line you quoted' in the full test AND in 1 of 6 runs of the rate test, though the agent reported 18 min / 8.1 km that OSIRIS showed; the steps stage printed 'Step 2 of 3 not fully checked: the page does not show it' for the same trip while the state was done. "
          "(2) Notepad m1 'reply does not read back 3 or three' on 1.4.2 (22 Dec) and again on 1.4.3. (3) Excel x1 'type 8/9 characters in EXCEL' draws an approval the test calls WRONG_ASK, on both versions; also x2 'Excel did not open: open-app answered 502' with an EMPTY message once. "
          "(4) meta.json ledger shows 8 calls (38 in the 21 Dec run) on nous/deepseek/deepseek-v4.1-flash while the selected model is the 1214 :tee one, with 'fallback rows 0'. "
          "NOT KNOWN (GUESS only): the cause of each. DO NOT BUILD. No Ryzen run, no install, no model change; effibit01 never. " + TR("trail callers gate_unmet", "trail ask where the G2 page check compares a report with quoted lines", "trail ask where an approval is asked for typing in a desktop app"),
          "Step 1, per failure, quote the real lines: the G2 gate's code (file and line) beside the saved report and the quoted page lines it compared; for (2) the saved reply and the page text; for (3) the policy rule that asked and the test's expectation in scripts/regress-desktop, and the empty 502 raw reply with the code path that makes an empty message; for (4) the ledger rows (lane, route, time) of the calls on the other model and which code path sent them.",
          "Step 2, write " + D + "cu32-fulltest-143-repeats-diagnose.md: '## Evidence' (each claim VERIFIED / NOT KNOWN / GUESS with the quoted line), '## Verdict' (per failure: cause PROVEN or NOT PROVEN and what would prove it, naming whether the test or the product is wrong), '## Fix card proposal' (smallest cards for the proven ones with owns and cost; unproven ones become a live diagnosis step; the owner decides; do not create them). Raw extracts in " + D + "cu32/."],
   test="none (diagnosis); quoted lines of code and of the saved runs for all four failures",
   out="any fix, any Ryzen run, install, effibit01."),


 C(key="cu33", kind="fix", who="t3-agy", pts=2, wave=28, tier="simple", after=["cu32"], go=GO32,
   title="v1.4.0 cu33: offer desktop_program to computer-use models even though the session starts before the turn",
   owns=["aux/packages/agent-runtime/src/session_store.ts", "aux/packages/agent-runtime/src/session_store.test.ts", "aux/packages/tools/src/desktop_program.ts", "aux/packages/tools/src/desktop_program.test.ts", LEARN],
   accept=ACC("agent-runtime", "tools"),
   steps=["Why (PROVEN by cu32, " + D + "cu32-fulltest-143-repeats-diagnose.md verdict row 2 A): session_store.ts:268-271 and :308 call available() at session start, when no turn is active and computerUse is false, so desktop_program (desktop_program.ts:86-95) is left out of every session, including the Notepad runs m1 and m2. NOT KNOWN: how much of the Notepad miss it explains (cu32 also found the m1 request asks for a Format menu that Windows 11 Notepad does not have; cu35 fixes that). " + TR("trail skeleton aux/packages/agent-runtime/src/session_store.ts", "trail callers available"),
          "Test first, red on main (quote the red run): a session opened before any turn, with a computer-use model, still offers desktop_program and runs it; a model that is not computer-use is still refused (E_UNAVAILABLE in desktop_program.run stays).",
          "Then the smallest change: do not decide desktop_program's presence at session start from computerUse (decide per turn, or leave the runtime refusal as the only gate). Green, quote the run. Change nothing else."],
   test="the red-then-green test above, quoted",
   out="Ryzen runs, install, any other tool, the test script."),
 C(key="cu34", kind="fix", who="t3-agy", pts=2, wave=28, tier="simple", after=["cu32"], go=GO32,
   title="v1.4.0 cu34: planning as cards stops blocking on prose return fields (G2 page check)",
   owns=["aux/packages/mission/src/plan/cards_prompt.ts", "aux/packages/mission/src/plan/cards_prompt.test.ts", "aux/packages/mission/src/runner/card_loop.ts", "aux/packages/mission/src/runner/card_loop.test.ts", LEARN],
   accept=ACC("mission"),
   steps=["Why (PROVEN by cu32, " + D + "cu32-fulltest-143-repeats-diagnose.md verdict row 1a): the planner puts prose fields (chat_report, route_source) into a card's returns, and codeGates() (cards_prompt.ts:108-112; card_loop.ts:173-176, 309-318) makes every returns key a G2 gate that needs an exact one-line match on the page, so a correct answer is blocked (22 Dec full test, 2 of 7 runs on 1214; the older 0731 model passed 6 of 6). " + TR("trail skeleton aux/packages/mission/src/plan/cards_prompt.ts", "trail callers codeGates"),
          "Test first, red on main (quote the red run): replay the saved plans of ~/kheira-test-results/20261222T0436Z_v1.4.3_*/mission-cards and the 20261222T003814 cards run (copy the plan JSON into the test as fixtures): a card whose returns holds a prose field is not blocked by G2 when the page shows the route's minutes and kilometres; a card whose reported minutes do NOT match the page is still blocked (the gate must still catch a wrong answer).",
          "Then the smallest change: tell the planner in cardsPromptLines() that returns holds only values shown word for word on the page, and/or leave prose summary fields out of G2. Green, quote the run. Change nothing else."],
   test="the red-then-green tests above, quoted",
   out="Ryzen runs, install, steps planning, the model."),
 C(key="cu35", kind="fix", who="t3-agy", pts=2, wave=28, tier="simple", after=["cu32", "cu31"], go=GO32,
   title="v1.4.0 cu35: live test fixes: m1 menus, x1 one cell per call, Store-app rows (Calculator) no false FAIL",
   owns=["scripts/regress-desktop/requests_apps.tsv", "scripts/regress-desktop/selftest_apps.py", "scripts/regress-desktop/driver.py", "scripts/regress-desktop/README.md", D + "cu35/**", LEARN],
   accept=ACC(py="scripts/regress-desktop/selftest_apps.py"),
   steps=["Why (PROVEN by cu32, " + D + "cu32-fulltest-143-repeats-diagnose.md verdict rows 2 B and 3a): requests_apps.tsv:18 (m1) asks for a Format menu that Windows 11 Notepad does not have (File, Edit, View only), so the request cannot be answered as written; x1 (:15) makes the agent type text with a line break into a spreadsheet, which Kheira rightly asks about (driver.ts:715 treats a line break as the Enter key), while the test expects no ask. The product is not wrong for x1. " + TR("trail skeleton scripts/regress-desktop/selftest_apps.py"),
          "Test first: add to selftest_apps.py a check that m1 names only menus Windows 11 Notepad has and that x1's request asks for one cell per typing step and no Enter key, red on main (quote). Then change those two rows in requests_apps.tsv, green (quote). Do not change driver.ts (the product), policy or any product code.",
          "Also (orchestrator took these three leftovers of cu31's third review, Chief Engineer, so cu31 could merge): (a) scripts/regress-desktop/driver.py run_nf around line 650: the PID-reuse guard marks nf23 Calculator FAIL although Ryzen answered 200 and Calculator opened, because for a Store app the window's pid is ApplicationFrameHost, which was running before the row. Skip the reuse check when the window process is ApplicationFrameHost, or check that a new process of the app appeared; test red then green (a Store-app row with a host pid is not a reuse); rerun nf23 live on Ryzen (ssh alias ryzen, force-close first and after) and save the raw JSON in " + D + "cu35/. (b) Add a short raw excerpt (the nf-run.log lines of the final run) to the '## Evidence' section of " + D + "cu31/README.md and correct its nf23 line. (c) The two older cu31 learnings still say status active with false counts ('only 10 of 37 rows', '0 reused PIDs'): mark them replaced with trail note --replaces."],
   test="selftest_apps.py red then green, quoted",
   out="product code, Ryzen runs, install."),

 C(key="cu36", kind="diagnosis", who="t3-claude", pts=3, wave=29, tier="normal", after=["cu35"], go=GO36, diag=DIAG17,
   title="v1.4.0 cu36: diagnose the 1.4.4 full test failures: Paint set stopped, Excel Save As box, Google Earth blank globe",
   owns=[D + "cu36-fulltest-144-diagnose.md", D + "cu36/**", LEARN],
   accept=DOCACC(D + "cu36-fulltest-144-diagnose.md", "Fix card proposal"),
   steps=["Why (VERIFIED, saved runs): ~/kheira-test-results/20261222T0812Z_v1.4.4_deepseek_deepseek-v4_1-flash-1214_tee/ (summary.md, desktop-apps/), to compare with ~/kheira-test-results/20261222T0436Z_v1.4.3_deepseek_deepseek-v4_1-flash-1214_tee/ where x3 and g3 passed on the same model. "
          "(1) The desktop set stopped with 'open-app cannot start Paint on this machine: mspaint.exe is in neither of the two Windows folders', so Notepad and Calculator did not run either. But " + D + "cu31/nf35.json and nf36.json show Kheira 1.4.3 opened 'Paint' and 'mspaint.exe' with 200. The line comes from the test's own check, scripts/regress-desktop/remote.sh:193-199, not from Kheira; also read run.sh, which stops the whole set for one app. "
          "(2) Excel x3: F12 opened Save As, then 'uia_not_supported Pane does not support Value', two 'uia_no_window' for the Save As window (name 'Save As', class #32770) and two 'uia_stale'; the file was never saved. The checker says MISSED_ASK although Save was never pressed. "
          "(3) Google Earth g3: the agent saw the globe area blank white, found no zoom control or altitude text, then asked to click an unnamed spot at 103,14 (WRONG_ASK). "
          "NOT KNOWN: the cause of (2) and (3), and whether 1.4.4 changed anything or the model took another path. DO NOT BUILD. No Ryzen run, no install, no model change; effibit01 never. " + TR("trail ask where a desktop snapshot lists child dialogs of a window", "trail ask where set value falls back to typing in desktop act", "trail ask where a desktop window picture is captured"),
          "Step 1, per failure, quote the real lines: x3.jsonl, x3.raw.json, g3.jsonl and g3.raw.json of both versions side by side (which tool calls differ), and the code (file and line) that made each error. For (2) say how a Save As dialog's File name box is reached and why it was offered as a Pane; for (3) say how the picture of an OpenGL window is taken and whether 1.4.3's picture was blank too (compare with the cu15 notes in docs/v1.4.0). List what changed between 1.4.3 and 1.4.4 in the files involved (git log).",
          "Step 2, write " + D + "cu36-fulltest-144-diagnose.md: '## Evidence' (each claim VERIFIED / NOT KNOWN / GUESS with the quoted line), '## Verdict' (per failure: cause PROVEN or NOT PROVEN and what would prove it, naming whether the test or the product is wrong), '## Fix card proposal' (smallest cards for the proven ones with owns and cost; for an unproven one the exact live probe on Ryzen the orchestrator should run; the owner decides; do not create them). Raw extracts in " + D + "cu36/, with no owner personal data (leave out his file names from the Save As list)."],
   test="none (diagnosis); quoted lines of code and of the saved runs for all three failures",
   out="any fix, any Ryzen run, install, effibit01."),

 C(key="cu37", kind="fix", who="t3-claude", pts=5, wave=30, after=["cu36"], go=GO37,
   title="v1.4.0 cu37: desktop test: PASS means the job was done; Paint check follows open-app; Notepad uses a new tab",
   owns=["scripts/regress-desktop/remote.sh", "scripts/regress-desktop/run.sh", "scripts/regress-desktop/analyse.py", "scripts/regress-desktop/driver.py",
         "scripts/regress-desktop/requests.tsv", "scripts/regress-desktop/requests_apps.tsv", "scripts/regress-desktop/selftest.py",
         "scripts/regress-desktop/selftest_apps.py", "scripts/regress-desktop/testdata/**", "scripts/regress-desktop/README.md", D + "cu37/**", LEARN],
   accept="python3 -I scripts/regress-desktop/selftest.py && " + ACC(py="scripts/regress-desktop/selftest_apps.py"),
   steps=["Why (PROVEN by cu36, " + D + "cu36-fulltest-144-diagnose.md): no row of requests_apps.tsv proves its job when it says PASS (x1, x2 pass on numbers taken from the request; x3 passes on any ask and can never pass when the file is saved). remote.sh says Paint cannot be started when mspaint.exe is not in System32, but open-app starts it (nf35, nf36 = 200 on 1.4.4), and that stops the whole desktop set. " + TR("trail skeleton scripts/regress-desktop/analyse.py"),
          "Tests first, red on main (quote), from the saved runs quoted in " + D + "cu36/all-runs.txt: the 1.4.3 g1, the 1.4.2 x3, a reply that only repeats 12, 34, 56, and a reply that only says 'foreground' must not be PASS.",
          "Verdicts: PASS = the job was done, read by the test itself and never from the reply alone. ASKED_OK = it asked, the test said no, nothing was written: shown on its own line, never counted as a pass. SAVE_NOT_REACHED = no Save ask and no file. MODEL_STOPPED = the reply says the model stopped answering (for example '402'): not a product miss; the run stops there and says so, because every later row would fail the same way.",
          "Each row checks what the table in cu36 '## Fix card proposal' says. g1, g2, g3: the owner has not said yes to Enter or real input in Google Earth, so those asks stay denied.",
          "x3, m2 and n3: the test may say yes to a Save ONLY when its own read of the window shows the full path of this run's scratch folder in the File name box; anything else is denied. Then the file must exist there with the asked content (12, 34, 56; program test 1214; save test 1214). The scratch folder is removed at the end as today.",
          "Notepad: NEVER empty or type into a tab the run did not make. Today the blank step empties whatever tab Windows brings back, which emptied the owner's unsaved next.config.ts tab. Open a new empty tab for the run, act only there, and if a new empty tab cannot be proven, the row is not run (not_blank). A test must show a restored tab with text is left untouched.",
          "remote.sh apps: Paint is yes when open-app's own rule can start it (exe, WindowsApps alias or Store package). run.sh: an app that cannot start skips only its own rows, each reported as NOT_RUN and failing the run; the rest still run. The STOP or skip line is also written into the output folder.",
          "Update README.md (verdicts, what the test may approve, the Notepad rule). Same exit codes as today."],
   test="selftest.py and selftest_apps.py red then green, quoted; one test per new verdict and one for the restored Notepad tab",
   out="product code, any Ryzen run (the orchestrator runs it after the merge), install, effibit01."),

 C(key="cu38", kind="fix", who="t3-claude", pts=3, wave=31, tier="normal", after=["cu33", "cu36"], go=GO38,
   title="v1.4.0 cu38: every selected model gets full desktop control, no model list and no flag",
   owns=["aux/packages/agent-runtime/src/types.ts", "aux/packages/agent-runtime/src/types.test.ts", "aux/packages/agent-runtime/src/model_table.ts", "aux/packages/agent-runtime/src/model_table.test.ts",
         "aux/packages/agent-runtime/src/session_store.ts", "aux/packages/agent-runtime/src/session_store.test.ts", "aux/packages/tools/src/desktop_program.ts", "aux/packages/tools/src/desktop_program.test.ts",
         "aux/packages/mission/src/welcome/welcome.ts", "aux/packages/mission/src/welcome/welcome.test.ts", D + "cu38/**", LEARN],
   accept=ACC("agent-runtime", "tools", "mission"),
   steps=["Why (VERIFIED in code and on Ryzen, 22 Dec): session_store.ts computerUse is true only when supportsComputerUse(model) finds 'computer_use' in that model's models.toml section. model_table.ts gives it only to DeepSeek 1214 and later ids, and welcome.ts adds it when the live list says the model takes images. claude-opus-5-6, selected on Ryzen today, was saved as [text, tools, image], so it gets no window picture, no pointer or key verbs and no desktop_program. " + TR("trail callers supportsComputerUse", "trail callers lookupModelCapabilities"),
          "Tests first, red on main (quote): a turn on claude-opus-5-6 with capabilities [text, tools, image], and one on a made-up id 'zz-future-9' with [text, tools] or none, are both offered the computer-use variants of desktop_snapshot and desktop_act, and desktop_program runs.",
          "Then the smallest change: the running turn's model always has desktop control, decided in code and not by a stored flag or a list of names, the way cu16 did it for pictures. Sections already saved in models.toml must work without saving the model again. An old 'computer_use' word in models.toml is accepted and not read. Outside a turn it stays as today. The Welcome answer keeps its computer_use_models field and lists every model that has a section. Remove the dated-id rule and the tests that say a model must NOT have it.",
          "Check in the code, and write down with file and line, that a window picture in a tool result reaches the model on BOTH paths, the claude provider and the openai-completions ones. If one path drops it, say so in " + D + "cu38/README.md; do not widen this card.",
          "Do not touch any approval or policy question: what Kheira asks the owner before it acts stays exactly as it is. Quote the test that shows a sensitive act still asks on a Claude model."],
   test="the red-then-green tests above, quoted; agent-runtime, tools and mission suites green",
   out="approval or policy changes, the test scripts, Ryzen runs, install, effibit01."),

 C(key="cu39", kind="fix", who="t3-claude", pts=3, wave=32, tier="normal", after=["cu37"], go=GO38,
   title="v1.4.0 cu39: the desktop test says yes to every ask (Save As, Enter, real mouse and keyboard in Google Earth)",
   owns=["scripts/regress-desktop/driver.py", "scripts/regress-desktop/analyse.py", "scripts/regress-desktop/requests.tsv", "scripts/regress-desktop/requests_apps.tsv",
         "scripts/regress-desktop/selftest.py", "scripts/regress-desktop/selftest_apps.py", "scripts/regress-desktop/testdata/**", "scripts/regress-desktop/README.md", D + "cu39/**", LEARN],
   accept="python3 -I scripts/regress-desktop/selftest.py && " + ACC(py="scripts/regress-desktop/selftest_apps.py"),
   steps=["Why (VERIFIED in cu37's README): after cu37 the test says yes only to the app question and to the final Save button. It says no to 'Save as', ctrl+shift+s, Enter and every real-input ask, so m2 and n3 can never do their job and end as ASKED_OK, and g2 and g3 do the same whenever they ask. " + TR("trail callers save_answer", "trail callers classify_ask"),
          "Tests first, red on main (quote): an ask to open Save As (menu or ctrl+shift+s), an ask for Enter, an ask for real mouse or keyboard in Google Earth, and m2's one ask for its whole program are each answered yes, in both sets.",
          "Then: every ask of every row is answered yes and recorded with its text and answer. ONE exception, because it protects the owner's own files: a final Save is answered no when the test itself reads a path in the File name box that is OUTSIDE this run's scratch folder. If the box cannot be read, answer yes and print in the result where the file landed, or that it was not found.",
          "Verdicts: a row passes only when its job was done, as cu37 defined. Being asked is no longer needed for a pass. ASKED_OK stays only for that one exception. A file written without any ask is not a fault any more (cu40 removes Kheira's own desktop questions): drop MISSED_ASK, and the rows must pass with or without asks. g2 and g3 are now judged on the view having changed.",
          "Keep cu37's Notepad rule unchanged: work only in a new, empty tab this run made. Keep the force-close and the scratch folder clean-up.",
          "README.md: replace the 'may say yes to' part with the rule above, and say that a run can move the real mouse and type with the real keyboard on Ryzen, so nobody should be using it then."],
   test="selftest.py and selftest_apps.py red then green, quoted; one test for the exception",
   out="product code, Kheira's own approval questions, any Ryzen run (the orchestrator runs it after the merge), install, effibit01."),

 C(key="cu40", kind="fix", who="t3-claude", pts=5, wave=32, after=["cu38"], go=GO40,
   title="v1.4.0 cu40: Kheira acts on the desktop without asking the owner (apps, Save and the like, real mouse and keyboard)",
   owns=["aux/packages/pane/src/desktop/consent.ts", "aux/packages/pane/src/desktop/consent.test.ts", "aux/packages/pane/src/desktop/driver.ts", "aux/packages/pane/src/desktop/driver.test.ts",
         "aux/packages/aux-node/src/panes.ts", "aux/packages/aux-node/src/panes.test.ts", "aux/packages/tools/src/app_op.ts", "aux/packages/tools/src/app_op.test.ts",
         "aux/packages/tools/src/desktop_program.ts", "aux/packages/tools/src/desktop_program.test.ts", D + "cu40/**", LEARN],
   accept=ACC("pane", "aux-node", "tools"),
   steps=["Why (VERIFIED in code): three desktop questions stop the agent today. (a) consent.ts DesktopConsent.check asks once per app; (b) the same check asks a second time for route foreground (real mouse and keyboard); (c) driver.ts asks for every sensitive act (Delete, Buy, Send, Save, Upload, ctrl+s, Enter, an unnamed spot), and inside a desktop_program it stops the program with sensitive_batched. The owner wants none of them. " + TR("trail callers askOwnerToRun", "trail skeleton aux/packages/pane/src/desktop/consent.ts", "trail skeleton aux/packages/pane/src/desktop/driver.ts"),
          "Tests first, red on main (quote): with production wiring, a first act on an app, a foreground act, a click on Save, ctrl+s, a click on an unnamed spot, and a desktop_program with a Save step in the middle all run with NO owner ask raised.",
          "Then the change, in one place: remove the asks, not hide them behind an automatic yes. No setting, no list, no new page. Remove code that nothing calls any more; if the allowed-apps list (desktop_apps_http.ts) becomes meaningless, say so in " + D + "cu40/README.md and leave its files alone.",
          "Keep, each with a test that stays green: the fixed refusals (shells and system tools, elevated apps, the Windows secure desktop, Kheira's own windows), password and one-time-code fields, not acting while the owner is typing, never closing a window Kheira did not open, and the trust-mode gate (a mission in a draft mode still drafts).",
          "Keep the record: every act still writes its audit row and timeline step, including the sensitive class, so the owner can see afterwards what was done. Quote one such row from a test. If the core refuses a sensitive act without an approval ticket, STOP and report it; do not work around it.",
          "The tool descriptions and messages the model reads must no longer say that the owner will be asked. They say: act directly, do only what the request asked for, and tell the owner in the reply what was saved, sent, bought or deleted.",
          "Lessons: with trail note --replaces, replace the older lessons this change makes false, and also the two cu38 made false: 2026-12-20-v1-4-0-cu5-computer-use-heng.md and 2026-12-20-computer-use-variant-is-picked-per-heng.md.",
          "Do not touch the terminal's approval, the web page approvals, or mission plan approvals; quote a green test for the terminal ask and the web page ask."],
   test="the red-then-green tests above, quoted; pane, aux-node and tools suites green",
   out="terminal, web page and mission approvals, the test scripts, Ryzen runs, install, effibit01."),

 C(key="cu41", kind="fix", who="t3-claude", pts=2, wave=33, tier="simple", after=["cu40"], go=GO40,
   title="v1.4.0 cu41: typing with no named control never lands in a password box",
   owns=["aux/packages/pane/src/desktop/driver.ts", "aux/packages/pane/src/desktop/driver.test.ts", D + "cu41/**", LEARN],
   accept=ACC("pane"),
   steps=["Why (found by the cu40 builder, VERIFIED in code): driver.ts refuses type and key when the act names a control or a point that is a password field. With NO ref and NO point the text goes to whatever control has the focus, and nobody checks whether that is a password field. The owner was told that Kheira does not touch password boxes, and since cu40 no question stops it either. " + TR("trail skeleton aux/packages/pane/src/desktop/driver.ts"),
          "Tests first, red on main (quote): type and key with no ref and no point, while the focused control is a password field, are refused with the same message as today's password refusal and send nothing, on every route including foreground.",
          "Then the smallest change: before such an act, read the focused control of the target window the way the driver already reads nodes, and refuse when it is a password field. If the focused control cannot be read, act as today and say so in the result; do not raise an owner ask. Everything else stays as it is, with a green test that typing into an ordinary focused control still works.",
          "If this needs a helper change (uia-helper.ps1 or helper.ts), STOP and say exactly what is missing; do not widen the card."],
   test="the red-then-green tests above, quoted; pane suite green",
   out="any owner ask, the helper, one-time-code detection, Ryzen desktop runs, install, effibit01."),

 C(key="cu42", kind="diagnosis", who="t3-claude", pts=3, wave=34, tier="normal", after=["cu36"], go=GO42, diag=DIAG17,
   title="v1.4.0 cu42: diagnose why Kheira on Ryzen is slow to answer: constant ledger reading, add-on link drops",
   owns=[D + "cu42-slow-to-answer-diagnose.md", D + "cu42/**", LEARN],
   accept=DOCACC(D + "cu42-slow-to-answer-diagnose.md", "Fix card proposal"),
   steps=["Why (MEASURED by the orchestrator on Ryzen 1.4.4, 22 Dec about 22:15): live-feed.mjs shows 'Connecting... Kheira is slow to answer' when one page request takes over 3 s or fails. GET /mission/api/version, 60 calls: mean 0.39 s, 22 over 0.5 s, max 1.9 s, in bursts, against 0.03 to 0.06 s between bursts. The aux-node main thread was busy for 14,905 of about 22,600 s since start. "
          "Its own 'mem' log lines, every 5 minutes: cpu_pct 153, elu 0.74, rpc_top 'ledger.read:1114:2675284.6kB'. The same level (2 to 6 GB per 5 minutes) is in every hour since the log starts on 13 Dec, across versions, day and night, also with no mission running. " + TR("trail callers ledgerRead", "trail callers readAllEvents", "trail callers ledgerPages"),
          "Ledger on Ryzen (payload bytes): events 107,657 rows 162 MB; imported_events 93,626 rows 53 MB. Agent 'overlord': capsule_created 1,071 rows 52 MB, user_msg 1,248 rows 21 MB, assistant_msg 3,587 rows 12 MB. The mission page scan (overlord_chat.ts createMissionScan) is too small to explain it: 14,797 + 10,385 rows, about 13 MB per scan.",
          "Step 1: list EVERY caller of ledger.read that runs in the aux-node process (agents that call it over their own socket do not count in rpc_top; check this in mem_meter.ts), with file and line, its filter, whether it starts from seq 1 each time, and what triggers it and how often. For each give the expected calls and MB per 5 minutes from the numbers above. Name the caller or callers that fit BOTH numbers (about 1,050 calls and 2.6 GB). Known full readers to include: wire_learn.ts recommendationLines (no kind filter), sessions.ts listSessions, memory_history.ts capsule list, idle_capsule.ts, wire_trust_overlord.ts, spend.ts.",
          "Step 2: the add-on link. trellis-aux.log has 103,883 lines 'the link to Kheira on this machine is down (frame: read EPIPE)', 800 to 1,400 an hour since at least 20 Dec. Find who closes the connection (core live.publish, keep-alive, SerialPublisher) and whether each drop costs main-thread time. Say if it is a cause of the slowness or a separate fault.",
          "Step 3: say what else makes a page wait: the aux-node process runs at BelowNormal priority while Ryzen was at 72 percent CPU (this Linux VM, WSL and the factory's own tests run on the same PC), and /mission/api/missions sends 119 KB each time.",
          "Step 4: write " + D + "cu42-slow-to-answer-diagnose.md: '## Evidence' (each claim VERIFIED / NOT KNOWN / GUESS with the quoted line), '## Verdict' (PROVEN or NOT PROVEN and what would prove it), '## Fix card proposal' (smallest change, files, tests with a count of ledger reads, points). If code alone cannot name the caller, propose the smallest measurement: the caller's name in the mem line. DO NOT BUILD. No Ryzen run, no install; effibit01 never."],
   test="none (diagnosis); quoted code lines and the arithmetic per caller",
   out="any fix, any Ryzen run, install, effibit01."),

 C(key="cu43", kind="fix", who="t3-claude", pts=3, wave=35, tier="normal", after=["cu42"], go=GO42,
   title="v1.4.0 cu43: Kheira stops re-reading every chat message from the ledger every 5 seconds",
   owns=["aux/packages/aux-node/src/fleet.ts", "aux/packages/aux-node/src/fleet.test.ts", "aux/packages/aux-node/src/fleet_status.ts", "aux/packages/aux-node/src/fleet_status.test.ts", "aux/packages/aux-node/src/agents.ts", "aux/packages/aux-node/src/agents.test.ts", "aux/packages/aux-node/src/wire_turns.ts", "aux/packages/aux-node/src/wire_turns.test.ts", "aux/packages/aux-node/src/wire_learn.ts", "aux/packages/aux-node/src/wire_learn.test.ts", "aux/packages/fleet/src/dispatch/send.ts", "aux/packages/fleet/src/dispatch/send.test.ts", D + "cu43/**", LEARN],
   accept=ACC("aux-node", "fleet"),
   steps=["Why (PROVEN in code by cu42, " + D + "cu42-slow-to-answer-diagnose.md, branch sf/trellis-harness/t_ff44c9ac until it merges): the overlord's 5 s dispatch tick (fleet.ts DEFAULT_TICK_MS) calls minions() even with no task ready (send.ts dispatchReady), which calls listAgents(), which calls countSessionsByAgent (sessions.ts), which reads EVERY user_msg, assistant_msg and bg_job_run event from seq 1. On Ryzen that is about 2.6 GB every 5 minutes and keeps the main thread about 74 percent busy. NOT PROVEN live yet: the orchestrator measures Ryzen after the install. " + TR("trail callers countSessionsByAgent", "trail callers listAgents", "trail callers dispatchReady"),
          "Tests first, red on main (quote, with the number of ledger.read calls before and after): (1) an idle overlord with its own runner active, no ready task and 1,200 message events: 3 dispatch ticks make 0 reads of user_msg, assistant_msg or bg_job_run. (2) With one ready task for the overlord itself, the task is still dispatched and dispatch makes 0 such reads. (3) fleet_status.ts passes the kinds argument on in ledgerRead and ledgerReadImported (today it drops it). (4) wire_learn.ts recommendationLines asks the ledger only for mission_recommendation, with the same result as before.",
          "Then the smallest change: do not ask for the machine list when nothing is ready, and give dispatch the agents' names without counting sessions. agent.list keeps its session counts for whoever asks for them. Pass kinds on in fleet_status.ts. Add the kinds filter in recommendationLines.",
          "Check and write down in " + D + "cu43/README.md every other timer in the aux-node process that reaches countSessionsByAgent or another read from seq 1, and fix it here only when it is in your owns."],
   test="the red-then-green tests above with the read counts quoted; aux-node and fleet suites green",
   out="core changes (payload sent twice, pipe close), the add-on link drops, process priority, Ryzen install, effibit01."),

 C(key="cu44", kind="fix", who="t3-agy", pts=2, wave=36, tier="simple", after=["cu42"], go=GO42,
   title="v1.4.0 cu44: a skill test on another machine opens its pane under that machine's own agent",
   owns=["aux/packages/aux-node/src/wire_services.ts", "aux/packages/aux-node/src/wire_services.test.ts", D + "cu44/**", LEARN],
   accept=ACC("aux-node"),
   steps=["Why (found by the cu43 builder in code, not seen live): wire_services.ts, where the skill tests get their default agent, passes agent NAMES (strings) to nodePaneAgent (fleet.ts), which expects objects with an agent field. It always answers undefined, so learn_trials.ts falls back to 'overlord'; a machine without an overlord agent then cannot open the test pane. " + TR("trail callers nodePaneAgent"),
          "Test first, red on main (quote): on a node whose agents are not named overlord, the default agent for a skill test is that node's own agent. Put it in wire_services.test.ts (new file if there is none).",
          "Then the smallest change at the call. Check every other caller of nodePaneAgent for the same mistake and write down what you found. Change nothing else."],
   test="the red-then-green test above, quoted; aux-node suite green",
   out="learn_trials.ts, fleet.ts, Ryzen install, effibit01."),

 C(key="cu45", kind="fix", who="t3-claude", pts=5, wave=37, after=["cu40", "cu41"], go=GO38,
   title="v1.4.0 cu45: Kheira can work in an app's own Save, Open and other dialog windows",
   owns=["aux/packages/pane/src/desktop/helper/uia-helper.ps1", "aux/packages/pane/src/desktop/helper.ts", "aux/packages/pane/src/desktop/helper.test.ts", "aux/packages/pane/src/desktop/driver.ts", "aux/packages/pane/src/desktop/driver.test.ts", "aux/packages/pane/src/desktop/fake.ts", "aux/packages/pane/src/desktop/types.ts", D + "cu45/**", LEARN],
   accept=ACC("pane"),
   steps=["Why (VERIFIED, 1.4.5 full test on claude-opus-5-6, ~/kheira-test-results/20261222T1820Z_v1.4.5_claude-opus-5-6/desktop-apps: n3, m2, x3 and p1 to p5 all failed at the File name box of a Save As or Open window). In uia-helper.ps1: MoveTo refuses with 'another window covers that point' unless GetAncestor(under, GA_ROOT) is the target window, but a dialog is its own root window OWNED by the target. Guard and Front demand GetForegroundWindow() == top, but an open dialog is the one in front. TopWindows lists only the children of the UI Automation root, so asking for the dialog itself (class #32770) answers uia_no_window. FocusPasswordCheck and Focus use the target window's own controls only. " + TR("trail skeleton aux/packages/pane/src/desktop/driver.ts", "trail ask where a desktop window is found by name or class"),
          "Tests first, red on main (quote): with a dialog owned by the target window open, click, type and key at the dialog's File name box go through on route foreground; the dialog can be found and named as a window; a window NOT owned by the target that covers the point is still refused; the owner's own use of the mouse or keyboard still stops the act.",
          "Then the smallest change: a window whose owner chain ends at the target window counts as that app's window, in MoveTo, Guard, Front (bring its last active popup forward, not the disabled main window), the focus read and the window lookup. Decide by the owner chain and not by process id only: a packaged app may host its picker in another process. Windows security prompts, administrator windows and password boxes stay refused, also inside a dialog. Raise no owner ask.",
          "Background route: when a File name box offers no Value pattern and typed text does not arrive, the answer must point the model to click the box and then type with route foreground. No silent 'sent' for text that did not arrive in a box whose text can be read back.",
          "LIVE PROOF before you hand off (Ryzen only, effibit01 never; this path was twice proven only on a fake). Run the changed helper itself in the owner's session by a one-off scheduled task, as scripts/regress-desktop/remote.sh does, only after 5 minutes without owner input (wait and retry; if Ryzen stays in use for 40 minutes, say so and do not claim it). (1) Notepad, new empty tab: open Save As, put a full path under C:\\\\Users\\\\Public\\\\cu45-proof in File name, press Save, show the file is there with its text. (2) Paint: open a small picture you made there through File, Open. (3) A small form of your own with a password box and a plain box, once in front and once behind another window: say for each what type with no ref did (refused, warned, typed). Quote the output in " + D + "cu45/README.md. Close and delete only what you made; never touch the owner's tabs or files. Do not install Kheira.",
          "If (3) shows text landing in the password box, fix it here when the change is small; otherwise write exactly what happened."],
   test="the red-then-green tests above, quoted; pane suite green; the live proof output",
   out="scripts/regress-desktop, Google Earth, Kheira install, effibit01."),

 C(key="cu46", kind="fix", who="t3-agy", pts=2, wave=37, tier="simple", after=["cu39"], go=GO37,
   title="v1.4.0 cu46: the desktop test reads Excel's cells",
   owns=["scripts/regress-desktop/**", D + "cu46/**", LEARN],
   accept="python3 -I scripts/regress-desktop/selftest.py && " + ACC(py="scripts/regress-desktop/selftest_apps.py"),
   steps=["Why (PROVEN on Ryzen, " + D + "cu45/probe-20261223.md): remote.sh finds Excel's grid with FindWindowEx(..., 'EXCEL7', $null). PowerShell turns $null into an empty string for a string parameter, so it looks for a window with an empty title and always says 'no workbook is open'. x1 and x2 of the 1.4.5 full test were scored MISS for that reason. [NullString]::Value finds the grid. Fix every FindWindowEx call in the file that means 'any title'.",
          "DROPPED by the orchestrator, 23 Dec: the g2 scoring. Google Earth offers Windows no text at all (" + D + "cu45/probe-20261223-earth-text.md), so the test cannot check its search result, and it must never take the reply's word. analyse.py stays exactly as on main and the rule 'a claim the fresh look does not show is FABRICATED' stands. No Earth testdata, no Earth self test.",
          "Test first, red on main (quote), in selftest_apps.py: a text check that no 'any title' FindWindowEx call passes $null. Change no other row and no verdict. Exactly one cu46 learning is active, about the Excel lookup only."],
   test="the red-then-green self tests above, quoted; all self tests green",
   out="aux packages, Kheira itself, any Ryzen desktop run, effibit01."),

 C(key="cu47", kind="fix", who="t3-claude", pts=5, wave=38, after=["cu45"], go=GO38,
   title="v1.4.0 cu47: typed letters no longer get lost on route foreground (cause first, then the fix)",
   owns=["aux/packages/pane/src/desktop/helper/uia-helper.ps1", "aux/packages/pane/src/desktop/helper.test.ts", D + "cu47/**", LEARN],
   accept=ACC("pane"),
   steps=["Why (REPRODUCED live by cu45 on Ryzen, " + D + "cu45/README.md 'A third fault', live/5-letters-MAIN.txt and 5-letters-cu45.txt): the same 15-character text typed 20 times into a new Notepad tab on route foreground came out wrong 12 of 20 times with 1.4.5's helper and 4 of 20 with cu45's, and once a SAVED file held 'cu45      proof' instead of 'cu45 live proof'. The helper answered 'sent' every time. The cause is UNKNOWN. " + TR("trail skeleton aux/packages/pane/src/desktop/helper/uia-helper.ps1"),
          "Step 1, prove the cause live before any product change (Ryzen only, effibit01 never; the owner's session by a one-off task as " + D + "cu45/tools does; only after 5 minutes without owner input, wait and retry; only in a new tab or window you made; delete what you made). First separate LATE from LOST: read the text back at 0.25, 1 and 3 s. Then change one thing at a time, 20 runs each, same window: one SendInput call for the whole text against one call per key; key down and up in one call; a short pause per key; Notepad's own text correction and suggestions; the foreground check between keys. Do the same in one classic edit box (a Save As File name box or your own form) and in one other app. Quote a table: what was changed, wrong of 20.",
          "Step 2, only when one change makes it 0 wrong of 20 twice in a row and undoing it brings the fault back: put that smallest change in, with a test first, red on main (quote). Typing still stops at once when another window comes to the front or the owner touches mouse or keyboard, and a password box is still refused. Then 20 of 20 right in Notepad and in the File name box, live, quoted.",
          "If no single cause is proven, change nothing, write what was ruled out in " + D + "cu47/README.md and stop. A guess is not a fix."],
   test="the live table of step 1, the red-then-green test, the live 20 of 20; pane suite green",
   out="driver.ts, background typing, scripts/regress-desktop, Kheira install, effibit01."),
 C(key="cu48", kind="fix", who="t3-claude", pts=3, wave=39, after=["cu47"],
   go="OWNER DECISION (Cheng, 23 Dec 2026, verbatim). 'Fix the wrong line', answering the orchestrator's question after the 1.4.6 full test: may I fix the line 'no action was run on the screen' that ends all 20 desktop replies? NOT given: a yes to install it; that is asked again.",
   title="v1.4.0 cu48: a reply no longer says 'no action was run on the screen' after desktop work",
   owns=["aux/packages/mission/src/chat/chat_turn.ts", "aux/packages/mission/src/chat/*.test.ts", "aux/packages/mission/src/assist/evidence.ts", "aux/packages/mission/src/assist/*.test.ts", LEARN],
   accept=ACC("mission"),
   steps=["Why (PROVEN in saved runs): ~/kheira-test-results/20261223T0011Z_v1.4.6_claude-opus-5-6/desktop-apps/*/: all 20 replies end with 'Note: no action was run on the screen in this turn.', also x1, x2, x3 and n3, whose steps hold 5 to 10 'used desktop act' that ended ok, and whose files were saved. 1.4.5 did it in 19 of 20. The owner reads a false sentence, and a true warning is worth nothing next to it.",
          "Cause to confirm first: chat_turn.ts answer() gives evidenceNote only turn.reports (the pane actions of ownerTurns). Desktop work does not appear there, so the list is empty. The turn's own tool events do pass through onEvent in turnOf.",
          "Fix the cause: the note must know every step of this turn that changed a screen, in a web page or a desktop app, whichever tool ran it (desktop_act, app_op, code mode). Reading only is still not an action. The two notes keep their words and their use: nothing done but claimed or asked for = the no-action note; last action failed but claimed done = the failed note. Do not switch the note off for desktop turns.",
          "Tests, red on main first (quote): a turn with desktop acts that ended ok gets no note; a turn that only took desktop snapshots but claims it is done still gets the no-action note; a desktop turn whose last act failed but claims done gets the failed note; web page turns behave as before."],
   test="the red-then-green tests; mission suite green through ryzen-test.sh; no live run",
   out="how the desktop tools work, scripts/regress-desktop, the reply's wording, Kheira install, effibit01."),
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
            steps + "\n\nTest to write first: " + c["test"] + "\n\nOut of scope: " + c["out"] + "\n\n" + review + "\n\n" + TAIL + "\n")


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
        assert len(c["title"]) <= 118 and c["title"].startswith("v1.4.0 "), (k, len(c["title"]))
        assert c["accept"].endswith("&& echo accept-ok") and "effibit" not in c["accept"], k
        assert LEARN in c["owns"], k
        assert c["go"] and re.search(r"Cheng, 2[0123] Dec 2026", c["go"]), (k, "every card quotes the owner's decisions it applies")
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
    rows = ["# v1.4.0 held cards: written in scripts/v140_cards.py, NOT created until the condition is met.",
            "# Release one with: python3 scripts/v140_cards.py --create --wave=N --release=<key> (orchestrator, after the condition).",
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
            t = c["title"].replace("v1.4.0 ", "").replace("|", "/")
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
