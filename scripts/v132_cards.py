"""Kheira v1.3.2 cards: fixes with proof, diagnoses first, designs held for the owner.

Cheng 17-18 Dec (verbatim): "Can start v1.3.2 build in parallel. Once the tests are completed, add into the build v1.3.2. Install
only when i say so. I will be resting so based on your judgement do what you can. Important decisions leave it to the morning when
i am up." and "Use software factory and chiefengineer and reach as reviewer. No more than 3 jobs in the sw factory at a time."
Design (one D-section per card, proven vs guess): docs/v1.3.2/v132-design.md. Plan card t_d413f36d, written by ChiefEngineer.

Kinds: fix (cause proven: live run + code), removal (owner order, JEV), diagnosis (reproduce on Ryzen, write findings, NO product
change), design (options + recommendation; written by chiefengineer, reviewed by Reach), build (written now, HELD until the owner's
yes or a diagnosis proves the cause; listed in docs/v1.3.2/hold-create.txt). Cheng 18 Dec "Go" then "All": every held
build card is released with the design's recommended option (cs1: his own pick, A2 on 18 Dec, replacing A1) and
carries go=<decision>; they sit in waves 8-11 (12 factory cards at 3 per wave) so nothing in waves 1-7 is recreated;
bk1d (wave 12) is the minion half the orchestrator cut out of bk1c (t_0b8e4e94) after its builder proved it needs more files.
k62e-k62h (waves 13-14) are the k62a gaps that were never carded (Cheng 19 Dec: "Approved the remaining build and then install").
Lanes: factory (t3-claude / t3-agy) at most 3 cards per wave; chiefengineer (designs) and dev2 (looks) are not factory jobs.
LIVE lane: cards that drive Kheira on Ryzen through the owner's Edge (OSIRIS) run one at a time, chained by `after`.
DRY RUN by default; nothing is created unless --create is given, and never a held card unless --release=key names it.
Usage: python3 scripts/v132_cards.py [--wave=N] [--only=k,k] [--md] [--body=key]     dry run (checks + table)
       python3 scripts/v132_cards.py --write-hold                                   rewrite docs/v1.3.2/hold-create.txt
       python3 scripts/v132_cards.py --create --wave=N [--release=k,k]              create ONE wave (orchestrator only)
"""
import fnmatch, json, os, re, subprocess, sys

REPO = "/home/ngom/fleet-workspaces/trellis-harness/trellis"
CARDS_TXT = "/home/ngom/trellis-demo/.deploy/1.2.0/cards.txt"
HOLD_TXT = os.path.join(REPO, "docs/v1.3.2/hold-create.txt")
ARGS = list(sys.argv[1:])
CREATE = "--create" in ARGS
P = "aux/packages"
AT = "aux/packages/tools/src/"
AN, AR, MI, MS = f"{P}/aux-node/src/", f"{P}/agent-runtime/src/", f"{P}/mission/src/", f"{P}/mission/static/"
CB = "core/internal/claudebridge/"
SDK, MEM = f"{P}/aux-sdk/src/", f"{P}/memory/src/"
LEARN = ".trail/learnings/**"
D = "docs/v1.3.2/"
DESIGN = D + "v132-design.md"
F = "/home/ngom/.local/bin/kheira-accept"
GO = "bash /home/ngom/trellis-demo/ryzen-test.sh . go"
FACTORY = ("t3-claude", "t3-agy")
SUBSCRIBE = ["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
             "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
             "--delivery-mode", "notify+wake"]
FIELD_TOKENS = re.compile(r"\b(?:accept|owns|budget|harness|spec|repo|base):")
MAX_BODY = 6500


def ACC(*pkgs, go=False, py=None):
    parts = ([GO] if go else []) + ([F + " " + " ".join(f"--filter @trellis/{p}" for p in pkgs) + " test"] if pkgs else [])
    parts += [f"python3 -I {py}"] if py else []
    return " && ".join(parts) + " && echo accept-ok"


def DOCACC(path):
    """Diagnosis/design cards change no product file: the accept checks the findings file has its fixed sections."""
    return (f"test -s {path} && grep -q '^## Evidence' {path} && grep -q '^## Verdict' {path} && grep -q '^## Cards' {path} "
            "&& echo accept-ok")


def TR(*qs):
    return "Find the code with Trail (shell): " + "; ".join(qs) + "."


BRIEF = ("Kheira v1.3.2 (Cheng 17-18 Dec: build v1.3.2 in parallel; install only when he says). Find code with Trail first (trail "
         "ask / callers / skeleton, as shell commands). Tests first. Add a Trail learning with `trail note` (decided / ruled out / "
         "watch out, naming file:line) and stage .trail/learnings in the same commit. No deploy, no install, no push. Commit after "
         "each step. If the work needs a file outside owns, stop and say so in the handoff.")
RULES = ("v1.3.2 RULES (every card). Owner rule 14 Dec: never guess a fix. Say in the handoff, line by line, what is VERIFIED (a run, "
         "a log line, a real response, a test) and what is a guess. Owner rule 12 Dec: every fix ships a test that fails before and "
         "passes after; quote both runs. Plain words in every text the owner sees. The design section for this card is "
         + DESIGN + " (same key); if this body and the design differ, this body wins and you say so.")
DIAG = ("\n\nDIAGNOSIS CARD: change NO product file. Reproduce first, then explain. The findings file has exactly these sections: "
        "'## 1. Question', '## Evidence' (each run: time, stamp dir, the exact log/ledger/response lines quoted), '## Verdict' "
        "(per symptom: cause PROVEN with the evidence line, or NOT PROVEN and what would prove it), '## Cards' (the fix cards the "
        "evidence supports, each with owns, the test that fails on main, the gate if it is a repeat bug). Keep raw logs under the "
        "card's folder in docs/v1.3.2/, with no secret, token or owner personal data.")
DESIGNRULE = ("\n\nDESIGN CARD (chiefengineer writes, Reach reviews): read the code first and design to fit it. The file has "
              "'## 1. Question', '## Evidence' (what exists today, file:line), '## Options' (each with cost, risk, migration, "
              "rollback), '## Verdict' (the recommendation and why the others lost; 'OWNER DECIDES' on the open points), '## Cards' "
              "(the build cards, matching the held cards in scripts/v132_cards.py or saying what to change in them). No product code.")
TAIL = ("RYZEN ONLY (owner rule): tests only through /home/ngom/trellis-demo/ryzen-test.sh <worktree> <packages> ('go' for core); "
        "never node --test, pnpm test or go test on this Linux box, not in a subagent either. effibit01 is OFFLINE for a week: never "
        "connect to it or plan anything that needs it. Never Kheira's own install on Ryzen (no installer, no service restart, no "
        "POST /ops/restart) unless the card says so and the orchestrator has the owner's yes.")
LIVE = ("\n\nLIVE ON RYZEN (this card drives the installed Kheira 1.3.1 on Ryzen; one live card at a time, the orchestrator keeps "
        "the order). Standing method (Cheng 17 Dec): OSIRIS on http://127.0.0.1:3000/ in the owner's Edge with the add-on attached, "
        "requests through the Overlord chat; runner ~/.hermes/scripts/trellis/osiris_ryzen.sh REAL=true (+ driver_ryzen.py), "
        "baseline ~/.hermes/scripts/trellis/osiris_ryzen_BASELINE_20261217.txt (17 Dec 20:29). Mission runs: "
        "~/.hermes/scripts/trellis/mission_cards_ryzen.py. Before a run: GET /mission/api/browser/status (connected:true means "
        "the owner's Edge is used) and GET /mission/api/machines (no other machine busy); check nobody else runs a harness (ps, "
        "pane w1:p1). Stop a mission only with POST /mission/api/<id>/stop, never /ops/stop. Point nothing at a real outside site. "
        "Close every tab and pane you opened; tell the orchestrator before and after the run (topic 27249).")
OWNER_GO = ("OWNER DECISION (Cheng 18 Dec, verbatim: \"Go\", then \"All\" = build every held v1.3.2 card, taking each design's "
            "RECOMMENDED option on every open point; install is a separate later yes). Applied here: ")
GO62I = "Cheng 19 Dec: 'Go with 1. Create n install' (create both fix cards, then rebuild and reinstall on Ryzen)"
GO62K = "Cheng 19 Dec: 'Open a card and check why the claude subscription fail. Check now'"
GO62L = "Cheng 19 Dec: 'I want the subscription to be resolved in v1.3.3 before it get installed'"
GO62M = ("Cheng 19 Dec: 'There is no need to verify each step rather verify the outcomes. The concern I have is the agent claimed he did these steps but didn't. "
         "How do I prevent this without overly creating too stringent check. As for the outcomes, the agent would reply what he done and he see. "
         "Basically is to verify the part of what he see.' and approved one design card for v1.3.5")
GO62N = ("Cheng 19 Dec: 'There is no need to verify each step rather verify the outcomes ... verify the part of what he see.' "
         "(design point D of k62m: a doubt never stops a mission alone)")
GO62O = ("Cheng 20 Dec: 'There is no need to verify each step rather verify the outcomes ... verify the part of what he see.' "
         "and 'Install after build and do full test again'")
GO62P = "Cheng 20 Dec: 'After you sort out the opus issues.' (about Claude Opus 5.5 on Kheira)"
GO62R = ("Cheng 19 Dec: 'There is no need to verify each step rather verify the outcomes. The concern i have is the agent claimed he did these steps but didn't. ... "
         "Basically is to verify the part of what he see.'")
GO62 = "Cheng 19 Dec: 'Approved the remaining build and then install' (the K62 gaps from k62a that were never carded)"


def C(**c):
    c.setdefault("after", [])
    c.setdefault("hold", None)
    c.setdefault("live", False)
    c.setdefault("owner", False)
    c.setdefault("go", None)  # the owner's decision applied to a released build card (Cheng 18 Dec "Go" + "All")
    c["cid"] = c["key"]  # accept_dryrun.py (kanban-build-orchestration) reads card["cid"] and body_of(card)
    return c


CARDS = [
 # ------------------------------------------------------------------ wave 1
 C(key="f16", kind="fix", who="t3-claude", pts=3, wave=1, item="16",
   title="v1.3.2 f16: a mission created or edited from the web keeps plan_style (cards) and its mode",
   owns=[MI + "web/routes.ts", MI + "web/types.ts", MI + "web/routes.test.ts", MI + "web/mission_update.test.ts",
         AN + "overlord_web.ts", AN + "missions.test.ts", LEARN],
   accept=ACC("mission", "aux-node"),
   steps=["Why, item 16 (PROVEN live and in code). Live, Ryzen 1.3.1, 17 Dec 21:35: POST /mission/api/missions with fields.plan_style "
          "'cards' -> the mission was planned as '4 steps' and its record has no plan_style; a top-level mode stayed None. Code: "
          "web/routes.ts parseCreateInput (~L237-284) copies only objective ... machines, and parseUpdateInput (~L287) the same; "
          "web/types.ts MissionFields has no plan_style; the store has it (store/api.ts FIELD_KEYS ~L113, CreateParams.mode ~L61, "
          "modeInit ~L168-173) and the planner reads it (plan/turn.ts ~L1134). aux-node overlord_web.ts createMission (~L119-124) "
          "passes only text, name, fields. " + TR("trail callers parseCreateInput", "trail ask 'plan_style cards planner'",
                                                    "trail callers modeInit"),
          "Tests first, each failing on main (quote the failing run): routes.test.ts: POST with fields.plan_style 'cards' -> "
          "createMission gets plan_style 'cards'; the same at the top level; 'steps' kept; any other value -> 400 E_BAD_REQUEST "
          "'plan_style must be steps or cards'; update (PATCH path the page uses) sets and changes it; top-level mode 'operator' "
          "reaches createMission, an unknown mode -> 400. missions.test.ts (aux-node): a mission created through the web service "
          "with plan_style 'cards' and mode 'operator' has record.plan_style 'cards' and a first mission_mode_set 'operator'.",
          "Fix: add plan_style to MissionFields and both parsers; add an optional mode to CreateMissionInput (the values the store "
          "takes, store/api.ts L61; map no labels here) and pass fields and mode through overlord_web.ts to missions.create. The "
          "setup page's own mode route (POST /mission/api/<id>/mode, static/mode.mjs) stays exactly as it is.",
          "Gate (repeat bug: a field the store knows is dropped by the web route): one table-driven test in routes.test.ts that "
          "posts every key of the store's FIELD_KEYS and asserts each reaches createMission. Run the accept on Ryzen and quote its "
          "tail. The live proof (mission_cards_ryzen.py cards) is the orchestrator's after Cheng says install."],
   test="routes.test.ts plan_style create/update/400 + mode + the FIELD_KEYS table; missions.test.ts record.plan_style and mode",
   out="the setup-page switch (ui16, held); the card runner; the step check (sc0); any planner change."),
 C(key="jv0", kind="diagnosis", who="t3-claude", pts=2, wave=1, item="2",
   title="v1.3.2 jv0: JEV inventory before removal: callers, settings, egress entry, ledger kind, tests, docs, notices",
   owns=[D + "jv0-jev-inventory.md", LEARN],
   accept=DOCACC(D + "jv0-jev-inventory.md"),
   steps=["Why, item 2. OWNER ORDER (Cheng 17 Dec, verbatim): \"As for the jev since it not working remove it completely in "
          "v1.3.2\". It replaces the 'JEV shadow mode until 50 cases' bar. Today (main 07195ceb) `git grep -il jev` outside docs "
          "names ~38 files; the fast-decision code also reaches files without the word: agent-runtime fast.ts, fast_privacy.ts, "
          "redact.ts, index.ts; aux-node fast_route.ts, wire_ui_overlord.ts (~L574-605 the decider via makeCoreFetch(.., 'jev', "
          "'model')), wire_ui_minion.ts, wire_learn.ts, wire_turns.ts; mission fast/ (api, router, checkplan, testdata), chat/work.ts "
          "(JEV_SURE ~L77, rule kind 'jev' ~L301), chat/chat_turn.ts ~L48, learn/health_guard.ts, learn/service.ts, static/team.* "
          "('Fast decisions (JEV)' card); aux-sdk types.ts, redact.ts; memory skill_runs.ts; core/internal/events/events.go "
          "(fast_decision kind ~L114, L432) and schema/v1/events.json (~L4392); THIRD_PARTY_NOTICES.md (hermes-jev); "
          "docs/fast-decisions.md. False hits: base64 in assist-panel.css and test_inner.sh, vendor .tgz. "
          + TR("trail ask 'fast decision JEV decider'", "trail callers createFastDecider", "trail callers gateStrings"),
          "For EVERY file: what the JEV part does, who calls it, which test covers it, and which removal card takes it (jv1 aux-node, "
          "jv2 mission, jv3 agent-runtime + aux-sdk + memory + notices, jv4 core + schema + docs + gate). Name any NON-JEV caller of "
          "a ported function (e.g. redact.ts using the privacy port): that function stays (renamed out of fast_*), and so does its "
          "licence notice.",
          "Settings and migration: where fast.json lives and who reads it; the team-page settings route; the core egress entry named "
          "'jev' (where defined: core config, installer, models.toml?); which loaders reject unknown keys (aux.toml config.ts, "
          "models.toml, core egress/config). Read-only on Ryzen (ssh dir/type, change nothing): is there a fast.json or a jev egress "
          "entry in C:\\ProgramData\\Trellis? Ledger: does core refuse or drop an event of an unknown kind on replay/verify? Prove it "
          "with a fixture run on Ryzen (a ledger holding one fast_decision event, read by today's core) or the test that pins it.",
          "Verdict: the final owns list per removal card (the orchestrator updates jv1-jv4 before creating them), the allowlist of "
          "JEV text that may stay (CHANGELOG history, old card scripts scripts/v*_cards.py, a legacy ledger field if core must keep "
          "reading old events, false hits), and the order that keeps the suite green at every merge (callers before callees)."],
   test="none (diagnosis); the doc's '## Cards' lists the owns per jv1-jv4 and the gate allowlist",
   out="removing anything (jv1-jv4)."),
 C(key="sc0", kind="diagnosis", who="t3-claude", pts=4, wave=1, item="4", live=True, tier="complex",
   title="v1.3.2 sc0: diagnose the mission step check that blocked a done step, the denied type and the failed note call",
   owns=[D + "sc0-step-check.md", D + "sc0/**", LEARN],
   accept=DOCACC(D + "sc0-step-check.md"),
   steps=["Why, item 4. Evidence so far (Ryzen 1.3.1, 17 Dec 22:11-22:15, mission m-01MA25FPK4WPB6DHV3CHQ9Q0KH, steps path, "
          "Apprentice, worker deepseek/deepseek-v4.1-flash): step 2 (set Marina Bay Sands as the start) BLOCKED after 212 s; the "
          "agent's own result says the start box reads 'Marina Bay Sands' but the step check could not confirm it; also "
          "approval_denied on a type action (app.act ttl) and a failed note call ('content: unknown field'). Files: "
          "/home/ngom/.cache/mission-cards-ryzen/20261217T221118-steps/summary.txt and chat.txt. Cause NOT proven for any of the 3.",
          "Reproduce 3 times on Ryzen with the steps path (mission_cards_ryzen.py steps, same objective, Apprentice), each run in its "
          "own stamp dir; also once with mode Operator to separate the approval effect. Approvals: the owner is asleep, so an "
          "Apprentice ask that nobody answers times out; record whether the ttl denial is that (an ask that expired) or a refusal by "
          "a rule, from the approval events, not from the words.",
          "Per symptom, from code and ledger: (a) the step check: which code decides 'confirmed' " + TR(
          "trail ask 'step check confirm expected page'", "trail ask 'step done check result unconfirmed blocked'") + " Quote "
          "the expected words it looked for, what it read from the page (or why it read nothing), and the agent's result text; say "
          "whether the page really showed Marina Bay Sands (screenshot or page read at that moment). (b) approval_denied on type: "
          "the gate, the ttl value, whether an ask reached the owner. (c) the note call: the tool schema vs the arguments the model "
          "sent (history_grep on the session, see fleet lesson 15 Dec) and whether 'content' is a name the prompt taught it.",
          "Write " + D + "sc0-step-check.md. In '## Cards' give a fix card per PROVEN cause with the test that fails on main; for a "
          "symptom you could not reproduce 3/3, say so and propose nothing. Note for cz0: whether the card path's page-word gate "
          "(card/accept.ts) has the same weakness, by code reading only."],
   test="none (diagnosis); 3 reproductions + 1 Operator run, evidence lines per symptom",
   out="any product change; the card size (cz0); the create route (f16)."),
 C(key="cz0", kind="design", who="chiefengineer", pts=3, wave=1, item="3/19", owner=True,
   title="v1.3.2 cz0 design: a task-level mission card (outcome, app, inputs, owner rules, report) and its done check",
   owns=[D + "cz0-task-level-card.md", LEARN],
   accept=DOCACC(D + "cz0-task-level-card.md"),
   steps=["Why, item 19 (Cheng 17 Dec, verbatim): \"Do a detail analysis first. Dont just fix. Is the card too much info and or little "
          "info. It should be at task level and let the agent figure it out and not step by step instructions\". Analysis "
          "~/.hermes/scripts/trellis/mission-card-analysis-17dec.md: rendered card 1,948 chars / 286 words for one sentence; planner "
          "fills a 13-field JSON; validateCard forces 1-4 gates + returns + limits (card/validate.ts ~L123-229); the prompt repeats "
          "mode and tab rules, shows limits and ids, carries how-to (learned, skills_hint) and expected page words as the gate "
          "(card/accept.ts).",
          "Compare (Ryzen 1.3.1, 18 Dec 00:58-01:26, ~/.cache/card-compare-ryzen/<stamp>/results.json; numbers are what the agent "
          "reported, not checked against the page): full card 3/3 ok avg 97 s 19.3 steps; short card 4/4 ok avg 108 s 16.5 steps; "
          "one sentence 4/4 ok avg 90 s 21 steps; 0 DSML text calls; 4 runs lost to an Edge link drop (being rerun). Read: card size "
          "made no visible difference on a simple route. So: design it to remove the page-word gate and the bookkeeping, and do NOT "
          "promise a speed gain. Use the rerun numbers if they exist when you write.",
          "Design: the card text (outcome sentence, app and where, inputs, owner rules, what to report as named fields), what leaves "
          "the prompt (limits, ids, 'card x of y', the doubled mode/tab lines, learned, skills_hint), what the done check becomes "
          "(the agent's evidence lines + every report field present and typed; no hand-guessed page words), what validateCard keeps, "
          "how cards_prompt.ts shrinks, the wrong-number safety test (planted wrong page), and the migration for stored cards. "
          "Options: A keep today's card; B short task card + evidence check (recommended); C one sentence + report fields. OWNER "
          "DECIDES before cz1 is created."],
   test="none (design)",
   out="building it (cz1, held); the step check of the steps path (sc0)."),
 # ------------------------------------------------------------------ wave 2
 C(key="jv1", kind="removal", who="t3-claude", pts=4, wave=2, after=["jv0"], item="2",
   title="v1.3.2 jv1: remove JEV from aux-node (fast route, watch decider, wiring); an old fast.json is ignored",
   owns=[AN + "fast_route.ts", AN + "fast_route.test.ts", AN + "fast_act.test.ts", AN + "fast_monitor.test.ts",
         AN + "wire_ui_overlord.ts", AN + "wire_ui_overlord.test.ts", AN + "wire_ui_minion.ts", AN + "wire_ui_minion.test.ts",
         AN + "wire_learn.ts", AN + "wire_turns.ts", AN + "wire_turns.test.ts", LEARN],
   accept=ACC("aux-node"),
   steps=["Why, item 2, OWNER ORDER (Cheng 17 Dec): \"As for the jev since it not working remove it completely in v1.3.2\". "
          "Inventory: " + D + "jv0-jev-inventory.md (its '## Cards' jv1 owns list wins over this one; the orchestrator syncs it "
          "before create). aux-node goes first because it calls the agent-runtime and mission JEV code.",
          "Delete the fast route, the JEV decider (wire_ui_overlord.ts ~L574-605, ~L758) and the minion/turn hooks that call it; the "
          "watch jobs and skill routes take the path they take today when the decider answers fallback (pin that with tests on "
          "main FIRST, then delete). " + TR("trail callers createFastDecider", "trail skeleton aux/packages/aux-node/src/fast_route.ts"),
          "Migration safety, test first: a node whose state dir still holds an old fast.json (and an aux.toml/models.toml with the "
          "keys jv0 lists) starts and answers chat; nothing reads the file any more. Quote `wc -l` of owned product files before/"
          "after. No JEV word left in owned files (the jv4 gate will check)."],
   test="pin tests (watch job and skill route behave as with a fallback decider) pass before and after; old fast.json + old keys "
        "load; fast_* aux-node tests deleted with their code",
   out="mission, agent-runtime, core (jv2-jv4); any change to watch jobs beyond dropping the decider."),
 C(key="mr0", kind="diagnosis", who="t3-claude", pts=3, wave=2, item="17", tier="complex",
   title="v1.3.2 mr0: prove with a failing test why a model change in Welcome does not reach the mission worker",
   owns=[D + "mr0-model-reload.md", AN + "model_reload.test.ts", LEARN],
   accept=ACC("aux-node"),
   steps=["Why, item 17 (Cheng 17 Dec: \"Need to fix this in the next version.\"). Evidence (Ryzen, 17 Dec): (1) Overlord, worker and "
          "chat set to claude-sonnet-5-5[1m] in Welcome (agents/overlord.toml, worker.toml, overlord-assist.toml): chat answered in "
          "11 s, the mission worker stopped with 'Claude Code is not signed in, or its sign-in has expired' (aux log 13:52Z "
          "fleet/missions; text from agent-runtime errors.ts ~L376). (2) After the three files went back to deepseek, the chat took "
          "it at once but the worker still said Claude not signed in at 22:07, until POST /ops/restart target aux. (3) Welcome kept "
          "showing claude-sonnet-5-5[1m] after the files changed. Causes NOT proven.",
          "Find how each agent learns its model: chat (assist.ts ~L236 reads agents/*.toml or welcome.json), worker and planner "
          "(agent runtime started once? cached profile?), and where Welcome saves (mission/src/welcome/welcome.ts). "
          + TR("trail ask 'worker model toml read once start'", "trail callers ensureOverlordAgentProfiles",
               "trail ask 'welcome save model agents toml'"),
          "Write aux-node model_reload.test.ts: change worker.toml's model (as Welcome does) and run the next mission turn: it must "
          "use the new model; and welcome.json and the agent files agree after a save and after a hand edit. Run it on Ryzen, quote "
          "the FAILING run, then commit each failing test with { skip: 'mr0: fails on main, mr1 fixes' } so the suite stays green. "
          "Also say, by reading code and the 13:52Z log only, why the worker's Claude sign-in differed from the chat's (process, "
          "user, env, config dir); that part feeds cs0.",
          "Findings in " + D + "mr0-model-reload.md with the four sections; '## Cards' updates mr1's owns."],
   test="model_reload.test.ts fails on main for the worker (quoted), committed skipped with the reason",
   out="the fix (mr1, held); the sign-in flow (cs0)."),
 C(key="k62a", kind="diagnosis", who="t3-claude", pts=4, wave=2, after=["sc0"], item="5/15", live=True, tier="complex",
   title="v1.3.2 k62a: same asks to the Overlord chat and the mission worker on Ryzen; what differs in code and in the text",
   owns=[D + "k62a-reply-compare.md", D + "k62a/**", LEARN],
   accept=DOCACC(D + "k62a-reply-compare.md"),
   steps=["Why, items 5 and 15. Cheng 17 Dec: \"I want both design to be harmonized, with all the good things in minion and the "
          "respond style of overlord on both systems\" and \"why i seeing the output from overlord agent is different again from minion "
          "output. It more pose with table which i dont see in minion?\". cc1-cc7 (one chat core) are merged on main (b99cceda .. "
          "4ddd6cac). VERIFIED 17 Dec: both pages draw replies with the same code (chat-cards.mjs -> chat-render.mjs), so the "
          "difference is the TEXT the agents write. Guess (not proven): different system prompts (Overlord ASSIST_SYSTEM_PERSONA vs "
          "the minion missioner persona). Design reference: harness docs/v1.3.0/k62-overlord-vs-minion.md section 5.",
          "First check which of cc1-cc7 the installed Ryzen 1.3.1 contains (GET version + release notes); say it plainly.",
          "Ryzen has no minion page chat (role overlord only; fleet lesson K62), so compare the Overlord chat with the mission worker "
          "of node n-local: 4 asks (2 OSIRIS routes, 1 place search, 1 plain question), each to both, each twice. Record per reply: "
          "seconds (Overlord 'assist timing' line in trellis-aux.log), model calls, step lines shown, tables/bold/lists counted, "
          "length. Put the two system prompts and tool lists side by side (from code: " + TR(
          "trail ask 'ASSIST_SYSTEM_PERSONA'", "trail ask 'missioner persona prompt'") + ").",
          "Verdict: each difference with its cause (code path, prompt line, or model choice) and whether it is proven. '## Cards': "
          "what k62b (held) must change, and any other gap where a minion fix is still missing on the Overlord."],
   test="none (diagnosis); 16 replies with timings and the prompt diff",
   out="changing prompts (k62b, held); the reply style decision (k62d)."),
 C(key="k62d", kind="design", who="chiefengineer", pts=2, wave=3, after=["k62a"], item="5", owner=True,
   title="v1.3.2 k62d design: one reply style for both chats (tables, bold, step lines): options and recommendation",
   owns=[D + "k62d-reply-style.md", LEARN],
   accept=DOCACC(D + "k62d-reply-style.md"),
   steps=["Why, item 5: the owner wants the Overlord's reply style on both systems. k62a's findings are the evidence.",
          "Options: A the Overlord style on both (markdown tables and bold allowed, as the owner said); B short plain replies on both; "
          "C tables only when comparing 3 or more items, bold only for the answer number. Each: what the owner sees, prompt text, "
          "cost in tokens/seconds from k62a. Recommend A written as ONE shared style text both personas import (one copy). OWNER "
          "DECIDES before k62b is created."],
   test="none (design)", out="building it (k62b)."),
 # ------------------------------------------------------------------ wave 3
 C(key="jv2", kind="removal", who="t3-claude", pts=5, wave=3, after=["jv1"], item="2", tier="complex",
   title="v1.3.2 jv2: remove JEV from mission (fast/, the quick-check rule, learn guard, team page card)",
   owns=[MI + "fast/**", MI + "chat/work.ts", MI + "chat/work_fast.test.ts", MI + "chat/chat_turn.ts",
         MI + "learn/health_guard.ts", MI + "learn/health_guard.test.ts", MI + "learn/service.ts", MI + "learn/skill_run.test.ts",
         MI + "http.test.ts", MS + "team.html", MS + "team.mjs", MS + "team.test.mjs", MS + "team.css", LEARN],
   accept=ACC("mission"),
   steps=["Why, item 2, OWNER ORDER (Cheng 17 Dec): \"As for the jev since it not working remove it completely in v1.3.2\". "
          "Inventory " + D + "jv0-jev-inventory.md ('## Cards' jv2 owns win). jv1 already removed the aux-node callers.",
          "Delete mission/src/fast/ (api, router, checkplan, testdata) and its settings route; chat/work.ts drops the 'jev' rule kind "
          "and JEV_SURE (a stored rule of kind 'jev' loads and is shown as not available, never crashes: test first); chat_turn.ts "
          "drops the JEV hook text; learn/health_guard.ts and service.ts drop the fast parts (pin today's non-JEV behaviour first). "
          + TR("trail callers checkPlan", "trail ask 'fast decisions team page card'"),
          "Team page: the 'Fast decisions (JEV)' card goes away with its tests (R76 tests deleted with the code; say which); no new "
          "look. Quote `wc -l` before/after."],
   test="a stored 'jev' rule loads without a crash; pinned non-JEV learn and work behaviour unchanged; team page renders without "
        "the card",
   out="agent-runtime, aux-sdk, memory, notices (jv3); core (jv4)."),
 C(key="ob0", kind="diagnosis", who="t3-claude", pts=3, wave=3, after=["k62a"], item="6", live=True, tier="complex",
   title="v1.3.2 ob0: why the Overlord agent cannot act in a pane opened in Kheira's own browser ('not attached any more')",
   owns=[D + "ob0-own-browser-pane.md", D + "ob0/**", LEARN],
   accept=DOCACC(D + "ob0-own-browser-pane.md"),
   steps=["Why, item 6 (17 Dec, standing-method note): the Overlord agent cannot act in a pane opened in Kheira's OWN browser and "
          "says it is 'not attached any more'; it acts fine in real-browser tabs. The words match mission/src/browserext/service.ts "
          "~L954 (BrowserExtError 'detached'), so a guess is that an act on the inner pane is sent to the add-on path. NOT proven.",
          "Reproduce on Ryzen: open http://127.0.0.1:3000/ (OSIRIS) with Open app and the 'Open in my real browser' box OFF (or "
          "POST /mission/api/minion/open-app with real_browser false if the overlord serves it; say which you used), then ask the "
          "Overlord chat to read and to click in it. Capture the pane id and source from GET panes, the agent's tool calls (ledger "
          "or history_grep) and the error line. Do it 2 times, then the same in a real-browser tab as the control.",
          "Trace the route the act takes: " + TR("trail callers BrowserExtError", "trail ask 'pane act route inner browser "
          "trellis_browser browser_ext'") + " Verdict: the exact line that sends the inner pane to the wrong path (or why not), "
          "and the fix card with its failing test."],
   test="none (diagnosis); 2 failing reproductions + 1 control, tool calls quoted",
   out="fixing it (card from the verdict)."),
 C(key="ad0", kind="diagnosis", who="t3-agy", pts=2, wave=3, item="10", tier="normal",
   title="v1.3.2 ad0: re-check the 9 add-on looks/fixes items (t_2c7220d2) on main: done, partly done or open",
   owns=[D + "ad0-addon-items.md", LEARN],
   accept=DOCACC(D + "ad0-addon-items.md"),
   steps=["Why, item 10: carry the parked add-on backlog t_2c7220d2 into v1.3.2 only for what is still open. Scope: harness "
          "docs/v1.3.0/k52-addon-scope.md (9 items: version notice, 'add-on reconnecting' wording, attach survives reload, shared "
          "side-panel renderer, looks/fonts (never the Blaze Type Rules fonts), timeout wording, close a tab Kheira opened, pin the "
          "extension origin, Talk in the side panel) and k51-hermes-browser-extension.md. Cheng: \"keep Kheira way of attaching "
          "tabs\"; copy Hermes looks (fonts, size, arrangement).",
          "For each item: git log / trail on main (v13q-v13s side-panel Talk, v13 cards) and the code today; mark done (commit), "
          "partly (what is missing) or open; for open ones say UI (dev2 does the look first, chiefengineer fallback) or fix (factory) "
          "and the proof it needs. Code reading and git only: no live run. " + TR("trail ask 'sidepanel renderer'",
          "trail ask 'add-on version notice'")],
   test="none (diagnosis)", out="building any item."),
 C(key="cs0", kind="design", who="chiefengineer", pts=3, wave=3, after=["mr0"], item="18", owner=True,
   title="v1.3.2 cs0 design: Claude sign-in the Hermes way (link, sign in, paste the code) for chat, worker and planner",
   owns=[D + "cs0-claude-signin.md", LEARN],
   accept=DOCACC(D + "cs0-claude-signin.md"),
   steps=["Why, item 18 (Cheng 17 Dec, verbatim): \"The way claude sign in is not correct. Look at hermes, i need to cut and paste "
          "the auth code after i sign in.\" Evidence: item 17, the chat answered on Claude and the worker said not signed in.",
          "Read the Hermes flow (plugin /home/ngom/.hermes/hermes-agent/plugins/claude-subscription-directsdk-experimental: how it "
          "shows the link, takes the pasted code, stores and refreshes the login), the K54 provider (harness docs/v1.3.0/"
          "k54-claude-subscription-provider.md, agent-runtime errors.ts ~L362-390, mission/src/welcome/api.ts ~L83-183) and mr0's "
          "finding on why the worker's sign-in differs.",
          "Options: A Kheira runs the sign-in itself (link + pasted code), keeps the login in the core vault and gives it to every "
          "agent process; B keep Claude Code's own login and make every agent run with the same user/config dir; C a long-lived "
          "token pasted once. Each with security (where the secret lives, who can read it), refresh/expiry, Windows service user, "
          "rollback. Recommendation + Welcome wording; OWNER DECIDES before cs1."],
   test="none (design)", out="building it (cs1)."),
 # ------------------------------------------------------------------ wave 4
 C(key="jv3", kind="removal", who="t3-claude", pts=4, wave=4, after=["jv2"], item="2",
   title="v1.3.2 jv3: remove JEV from agent-runtime, aux-sdk and memory; licence notice only if ported code stays",
   owns=[AR + "fast.ts", AR + "fast.test.ts", AR + "fast_privacy.ts", AR + "fast_privacy.test.ts", AR + "fast_version.test.ts",
         AR + "index.ts", AR + "redact.ts", SDK + "types.ts", SDK + "redact.ts", MEM + "skill_runs.ts", MEM + "skill_runs.test.ts",
         MI + "voice/notices.test.ts", "THIRD_PARTY_NOTICES.md", LEARN],
   accept=ACC("agent-runtime", "aux-sdk", "memory", "mission"),
   steps=["Why, item 2, OWNER ORDER (Cheng 17 Dec): \"As for the jev since it not working remove it completely in v1.3.2\". "
          "Inventory " + D + "jv0-jev-inventory.md ('## Cards' jv3 owns win). jv1 and jv2 removed every caller.",
          "Delete fast.ts (createFastDecider) and its tests, the index.ts export, the fast fields in aux-sdk types.ts and memory "
          "skill_runs.ts (an old skill_run record that still carries them loads: test first). The privacy port (fast_privacy.ts, "
          "hermes-jev privacy.py, MIT): if jv0 found a non-JEV caller (redact.ts), keep the functions under a plain name and keep "
          "the notice; otherwise delete it, its notice section and the notices.test.ts assertions together. "
          + TR("trail callers gateStrings", "trail callers createFastDecider"), "Quote `wc -l` before/after."],
   test="old skill_run record with fast fields loads; redact behaviour pinned before and after (if kept); notices test matches "
        "what remains",
   out="core and schema (jv4)."),
 C(key="oa0", kind="diagnosis", who="t3-claude", pts=2, wave=4, after=["ob0"], item="14", live=True,
   title="v1.3.2 oa0: reproduce 'open app' typed in Agent Chat not opening the Open app panel; find the line",
   owns=[D + "oa0-open-app-chat.md", D + "oa0/**", LEARN],
   accept=DOCACC(D + "oa0-open-app-chat.md"),
   steps=["Why, item 14 (Cheng 17 Dec, verbatim): \"from the chat agent, typing open app will open up the open app panel. This is "
          "supposed to be the design but was not wired up properly.\" Design: operate.html hides the Open app button because the "
          "chat says it; by code reading chat-cards.mjs opens the panel only when the line names an app or an address. With the "
          "button hidden the owner cannot reach the form or its 'Open in my real browser' box. NOT reproduced.",
          "Reproduce on Ryzen in the Overlord Operate page (headless playwright from /home/ngom/.hermes/hermes-agent/venv/bin/python3 "
          "with /usr/bin/google-chrome against http://trellis-overlord-ryzen:4443, never the owner's Edge for this card): type "
          "'open app', 'Open app', 'open an app' and 'open osiris'; record whether the panel opens and what the chat sent/answered. "
          + TR("trail ask 'open app panel chat line'", "trail callers openAppPanel") + " Also the minion page path by code only.",
          "Verdict: the exact line, and the oa1 test that fails on main (write the test text in the doc)."],
   test="none (diagnosis); 4 typed lines on the page with results",
   out="the fix (oa1, held until this proves the line)."),
 C(key="te0", kind="diagnosis", who="t3-claude", pts=2, wave=4, item="10",
   title="v1.3.2 te0: re-run the Talk echo harness on main (a80675f4 merged): spoken reply never posted, real interruption is",
   owns=[D + "te0-talk-echo-main.md", D + "te0/**", LEARN],
   accept=DOCACC(D + "te0-talk-echo-main.md"),
   steps=["Why, item 10: t_2f5f01b7 (Talk reply echoed back as the owner's message) was merged as a80675f4 with its end-to-end "
          "numbers only from the K63 branch run. Re-validate on main before calling it done. Harness: harness docs/v1.3.0/k60/ "
          "(echo_e2e.mjs) and K63 notes docs/v1.3.0/k63-echo-e2e-branch.md; headless Chromium only, never the owner's Edge.",
          "Before the run: node docs/v1.3.0/k63/wsprobe.mjs quick (a free voice slot); never kill a voice probe mid-session (it "
          "leaks a slot until aux restarts). Run the full set against main's voice.mjs + voice-echo.mjs: -50/-38/-26/-14 dBFS, "
          "realistic-stop, tail, real interruption, no-echo control. Pass = 0 chat POSTs in every echo run, 1 in the real "
          "interruption, control 0.",
          "Verdict: pass, or the failing run with its POST text; '## Cards' only for a failing run."],
   test="none (re-validation run)", out="voice code changes."),
 C(key="tf1", kind="fix", who="t3-claude", pts=2, wave=5, item="21",
   title="v1.3.2 tf1: the timing test 'minion page HTTP: five quick POSTs' no longer fails on a plain, quiet main",
   owns=[AN + "r181_minion_queue.test.ts", LEARN],
   accept=ACC("aux-node"),
   steps=["Why, item 21 (PROVEN, 18 Dec): on plain main 26465f86, with no card change and Ryzen quiet, `ryzen-test.sh <main> aux-node` "
          "failed exactly this test: aux-node pass 1169 fail 1, '✖ minion page HTTP: five quick POSTs all answer 200, in order; none is a 500 "
          "(989 ms)' (log /tmp/ryzen-test-26465f8608-424979.log). The same test failed in the Ryzen checks of jv0, jv1, jv3 and jv4 "
          "(each retry passed or failed on a different run). Cause (code reading, to confirm by running it): r181_minion_queue.test.ts "
          "~L72-81 sends five POSTs 12 ms apart with setTimeout and relies on that spacing for the arrival order, while the fake agent "
          "answers in 80 ms; on the Ryzen VM timers drift past 12 ms and the order changes. " + TR("trail ask 'r181 minion queue five quick POSTs'"),
          "Fix the TEST, never the product: make the order explicit instead of timed (send each POST only after the previous request "
          "has been accepted by the server, e.g. wait for the previous request's server-side arrival before sending the next, or use "
          "the fake agent's own call order), keep the same assertions (200 x5, answers A1..A5 in order, history order). Product files stay unchanged.",
          "Proof: run the test 20 times in a loop on Ryzen (ryzen-test.sh for aux-node, or node --test on this file inside the Ryzen "
          "worktree) before and after; quote both: before = at least one failure in 20 (if 0 of 20 fail, say so and stop: it was load), "
          "after = 0 of 20. Also name any other aux-node test you saw fail on main in these runs; do not touch them."],
   test="the same test, 20 runs on Ryzen: some fail before, 0 fail after", out="a quiet merge suite for every later card."),
 C(key="bk0", kind="design", who="chiefengineer", pts=3, wave=4, item="9", owner=True,
   title="v1.3.2 bk0 design: backup for the Overlord AND every minion: what, where, restore path",
   owns=[D + "bk0-backup-all-machines.md", LEARN],
   accept=DOCACC(D + "bk0-backup-all-machines.md"),
   steps=["Why, item 9 (Cheng 17 Dec, verbatim): \"the backup should not be just for overlord but for both overlord and minion\". "
          "T174 (t_1aebf424) is merged (8d44ef2a: core/internal/backup, trellisd backup run/serve, encrypted ledger append); spec "
          "013 default dir <state parent>/backup; aux.toml [backup] target/schedule/keep (aux-node config.ts ~L628-656).",
          "Per machine: what a minion holds that cannot be rebuilt (ledger, vault, learned skills, agents/*.toml, state files), size "
          "on Ryzen (read-only), the restore order. Options: A each machine backs up itself to its own disk, the Overlord shows "
          "every machine's last backup and starts a restore; B minions send encrypted backups to the Overlord; C both. Keys: who "
          "can decrypt a minion's backup. Recommend + restore test plan on Ryzen's n-local; OWNER DECIDES before bk1."],
   test="none (design)", out="building it (bk1)."),
 # ------------------------------------------------------------------ wave 5
 C(key="jv4", kind="removal", who="t3-claude", pts=3, wave=5, after=["jv3"], item="2",
   title="v1.3.2 jv4: JEV out of core events, schema and docs; gate: no JEV text or call left outside the allowlist",
   owns=["core/internal/events/events.go", "core/internal/events/events_test.go", "schema/v1/events.json",
         "docs/fast-decisions.md", "scripts/test_no_jev.py", "scripts/no_jev_allow.txt", LEARN],
   accept=ACC("aux-node", "mission", go=True, py="scripts/test_no_jev.py"),
   steps=["Why, item 2, OWNER ORDER (Cheng 17 Dec): \"As for the jev since it not working remove it completely in v1.3.2\". Gate "
          "named by the owner's backlog note: no JEV text or call left, full suite green. Inventory " + D + "jv0-jev-inventory.md.",
          "Core: stop the fast_decision kind from being written by anything; an OLD ledger that holds fast_decision events must "
          "still verify and replay (test first with a fixture event). If jv0 proved core must keep the kind to read old ledgers, "
          "keep it as a legacy read-only kind, drop the JEV words from comments and descriptions, and list the field name in the "
          "allowlist. " + TR("trail grep KindFastDecision core"),
          "docs/fast-decisions.md is deleted (CHANGELOG rows stay: history). scripts/test_no_jev.py: runs `git grep -il jev` (and "
          "the fast-decision names jv0 lists) and fails on any hit not in scripts/no_jev_allow.txt (CHANGELOG.md, old card scripts "
          "scripts/v*_cards.py, the base64 false hits, vendor archives, the legacy ledger field if kept, docs/v1.3.2/); each "
          "allowlist line has a reason. Show it failing on main (quote) and passing after."],
   test="old ledger with fast_decision events verifies/replays; test_no_jev.py red on main, green after",
   out="the aux packages (done in jv1-jv3)."),
 C(key="md0", kind="diagnosis", who="t3-claude", pts=2, wave=5, after=["oa0"], item="10", live=True,
   title="v1.3.2 md0: reproduce 'I can't read my own model' on Ryzen (Overlord chat and mission worker); prompt or tool",
   owns=[D + "md0-own-model.md", D + "md0/**", LEARN],
   accept=DOCACC(D + "md0-own-model.md"),
   steps=["Why, item 10 (t_a2f1466c part 1, Cheng 16 Dec): asked 'what model are you on now', the effibit01 agent said it cannot "
          "read its own model. effibit01 is offline, so reproduce on Ryzen: ask the Overlord chat and a one-step mission worker on "
          "n-local, 3 times each. Part 2 (effort per model) is merged (v13j 1dd28fb1): check the effort setting shows and is sent.",
          "Hypotheses, NOT proven: the prompt/task context never names the model; no tool returns it; a rule refuses it. Read the "
          "prompts and tool lists (" + TR("trail ask 'task_context model id persona'") + ") and the replies. Compare with Hermes, "
          "which names its model. Verdict + the fix card with its failing test if proven."],
   test="none (diagnosis)", out="the fix."),
# ------------------------------------------------------------------ released builds (waves 8-11): Cheng 18 Dec "Go" + "All"
 # Every design's RECOMMENDED option is applied (OWNER_GO in each body); cs1: Cheng's own words 18 Dec 'Go with A2 for claude subscription'.
 # Nothing earlier is recreated: waves 1-7 are created; the waves below hold only the released and new cards.
 C(key="mr1", kind="fix", who="t3-claude", pts=4, wave=8, after=["mr0"], item="17", owner=True,
   go="mr0 fix option A (AgentManager restarts an idle agent whose saved model changed; covers a Welcome save and a hand "
      "edit), and Welcome shows the agent files' model.",
   title="v1.3.2 mr1: a model change (Welcome or a hand edit) reaches the next mission turn; Welcome shows the files' model",
   owns=[AN + "agents.ts", AN + "agents.test.ts", AN + "model_reload.test.ts", MI + "welcome/welcome.ts",
         MI + "welcome/welcome.test.ts", LEARN],
   accept=ACC("aux-node", "mission"),
   steps=["Why, item 17, causes PROVEN in " + D + "mr0-model-reload.md (Verdict): an agent process reads its model once, at "
          "bus.hello (aux-node agents.ts ~L762, agent-runtime loop.ts ~L229), and keeps it until it stops; Welcome shows "
          "welcome.json's model (welcome.ts ~L180), which only a save writes. wire_services.ts is not needed (mr0 Cards). "
          + TR("trail skeleton aux/packages/aux-node/src/agents.ts", "trail callers startAgent"),
          "Unskip the three mr0 tests in model_reload.test.ts and quote them failing on main: 'a model saved in Welcome reaches "
          "the next mission turn of the running overlord agent', 'a hand edit of the agent files back to deepseek reaches the next "
          "mission turn', 'after a hand edit of the agent files, Welcome shows the model the files hold'. The control test and "
          "the save test keep passing.",
          "Fix (option A): AgentManager.startAgent compares the profile's model on disk with the one the running launch said "
          "hello with; when they differ and no turn or approval is in flight, it stops that process and starts a fresh one (a "
          "busy agent switches after its turn: test it). Welcome view() reads the model from agents/overlord.toml (provider "
          "from models.toml); welcome.json keeps only name, by and setup flags.",
          "Not a known repeat bug, so no live gate; the orchestrator's live check after install: save a model in Welcome, run one "
          "mission step, read the egress profile in the ledger row."],
   test="the three mr0 tests in model_reload.test.ts unskipped: red on main, green after; control and save tests stay green",
   out="the planner's model (overlord-plan.toml is not set by Welcome today; unchanged here); the Claude sign-in (cs1a/cs1b); "
       "the CR line-end toml reader (mr0's optional card, not cut)."),
 C(key="cz1", kind="build", who="t3-claude", pts=5, wave=8, after=["cz0", "sc0", "md0"], item="19", owner=True,
   tier="complex", live=True,
   go="cz0 option B. Open points, cz0's recommended answers: (1) B; (2) yes, drop learned and skills_hint from what the agent "
      "reads; (3) if OSIRIS does not show the inputs outside a text box, keep the inputs tie as 'ask the owner' (the safer "
      "answer); (4) yes, cz1 changes runner/card_loop.ts and card/report.ts.",
   title="v1.3.2 cz1: task-level mission card and evidence done check (no page-word gate, bookkeeping in code)",
   owns=[MI + "card/render.ts", MI + "card/validate.ts", MI + "card/accept.ts", MI + "card/types.ts", MI + "card/report.ts",
         MI + "card/card.test.ts", MI + "card/accept.test.ts", MI + "plan/cards_prompt.ts", MI + "plan/cards_prompt.test.ts",
         MI + "runner/card_loop.ts", MI + "runner/card_loop.test.ts", MI + "runner/card_evidence.test.ts", LEARN],
   accept=ACC("mission"),
   steps=["Why, item 19; the build is " + D + "cz0-task-level-card.md option B exactly (its numbers decide; no speed promise). "
          "The page-word gate and the value check live in card_loop.ts ~L95-167; the evidence field is parsed in report.ts. "
          + TR("trail skeleton aux/packages/mission/src/runner/card_loop.ts", "trail callers checkPage"),
          "First, read the OSIRIS result page once on Ryzen (route set, the pane read the runner uses) and record whether the "
          "start/destination names show outside a text box; write it in the handoff (it decides the inputs tie, open point 3: "
          "shown -> the tie checks them; not shown -> the tie asks the owner). Then tests first (all red on main, quote the "
          "runs): render of the cz0 example card has no mission id, card x of y, limits, mode, skills hint, learned, gates, and "
          "is under 700 chars; a stored old card with a page gate still loads and is checked as today; the planner reply with no "
          "gates gets G1 answer + G2 page_matches_answer, both required, and passes today's validateCard; PLANTED WRONG PAGE: "
          "the page shows 25 min / 14 km for another route, the report says done 25 / 14 for the card's inputs -> not accepted "
          "(inputs tie or evidence-line miss), rework says why; a report value not inside any quoted line -> not accepted; "
          "report status failed with numbers -> honest no, not done. Then build: render, cards_prompt shape, parseCardsReply "
          "fills G1/G2, checkMatch checks quoted evidence lines and the inputs, learnSpec done_when from objective + returns."],
   test="render size and content per cz0; old card loads and checks as today; planted wrong page is not accepted; "
        "failed-with-numbers is not done",
   out="the steps path and its step check (sc0 B1/A1, not cut); the live check of B inside the mission worker (a follow-up)."),
 C(key="md0-a", kind="fix", who="t3-claude", pts=3, wave=8, after=["md0"], item="10", owner=True, tier="complex",
   go="md0's recommended place: the agent runtime (one change covers the chat and the mission worker, as Hermes does).",
   title="v1.3.2 md0-a: every turn's prompt tells the agent which model it is running on (from the turn's own model)",
   owns=[AR + "session_store.ts", AR + "loop.ts", AR + "md0_model_line.test.ts", AR + "prefix_stable.test.ts", LEARN],
   accept=ACC("agent-runtime", "aux-node", "mission"),
   steps=["Why, item 10, cause PROVEN in " + D + "md0-own-model.md (Verdict 1-2): neither the chat's nor the worker's prompt "
          "names the model, so the never-fabricate rule makes the agent say it cannot read it. Hermes names it "
          "(agent/system_prompt.py ~L520-538). " + TR("trail ask 'effectiveModel turn model'", "trail callers toolDeclarations"),
          "Tests first in md0_model_line.test.ts (red on main, quote): (1) a runtime session whose profile model is "
          "deepseek/deepseek-v4.1-flash with a stub model that records its request: the request text contains "
          "'deepseek-v4.1-flash'; (2) model.set to a second catalog model, next turn: the request names the second one, not the "
          "first; (3) a fallback model in a turn is the one named.",
          "Fix: one plain sentence 'You are running on <model id>.' in every turn's prompt, taken from the turn's "
          "effectiveModel (loop.ts ~L584; model.set ~L957), placed in the runtime (system prompt or frozen prefix). Keep the "
          "frozen prefix stable between turns of the same model (prefix_stable tests stay green; change them only if the "
          "model line must move, and say why). Not a proven repeat, so no live gate."],
   test="md0_model_line.test.ts: the request names the profile model; after model.set the next turn names the new one",
   out="the answer rule (md0-b); the goal judgement of md0-c (investigate first, not cut); the chat's own assistNote copy."),
 C(key="ui16", kind="build", who="dev2", pts=2, wave=8, after=["f16"], item="16", owner=True,
   go="show the switch; default 'steps' (today's behaviour); words 'Plan as steps' / 'Plan as task cards'; dev2 does the look.",
   title="v1.3.2 ui16: setup page switch 'Plan as steps / Plan as task cards' sent with the mission (look by dev2)",
   owns=[MS + "mission-setup.mjs", MS + "mission-setup.html", MS + "mission-setup.css", MS + "mission-setup.test.mjs", LEARN],
   accept=ACC("mission"),
   steps=["Why, item 16: f16 (merged) made the create and update routes keep fields.plan_style ('steps' or 'cards'); the owner "
          "has no way to pick it. " + TR("trail skeleton aux/packages/mission/static/mission-setup.mjs"),
          "One switch in the setup form with exactly two choices, 'Plan as steps' (value steps, the default, today's behaviour) "
          "and 'Plan as task cards' (value cards); sent as fields.plan_style on create and on update; an existing mission shows "
          "its stored value; a mission with none shows 'Plan as steps'. Page kit tokens only; dev2 decides the look.",
          "Test first in mission-setup.test.mjs (red on main, quote): the default posts plan_style 'steps'; picking task cards "
          "posts 'cards' on create and on update; a stored 'cards' mission shows 'Plan as task cards'."],
   test="mission-setup.test.mjs: the switch posts plan_style (default steps) and shows the stored value",
   out="the planner, the route (f16), the card runner (cz1)."),
 # ------------------------------------------------------------------ wave 9
 C(key="cs1a", kind="build", who="t3-claude", pts=3, wave=9, after=["cs0", "mr1"], item="18", owner=True, tier="complex",
   go="Cheng 18 Dec, 'Go' then 'All'; for cs1 his words 'Go with A2 for claude subscription' (A2, 18 Dec; replaces his A1 "
      "pick): Kheira drives Claude Code's own sign-in as its own account; Claude Code keeps the login; nothing in the core "
      "vault; no OAuth client id of ours. cs0 cut A2 as one card; split: cs1a aux, cs1b the page.",
   title="v1.3.2 cs1a: aux runs Claude Code's own sign-in as Kheira's account (link, pasted code); a 401 says where to sign in",
   owns=[MI + "welcome/claude_login.ts", MI + "welcome/claude_login.test.ts", MI + "welcome/api.ts", MI + "welcome/api.test.ts",
         AR + "errors.ts", AR + "errors_e1.test.ts", LEARN],
   accept=ACC("mission", "agent-runtime"),
   steps=["Why, item 18 (Cheng 17 Dec: \"i need to cut and paste the auth code after i sign in\"); design " + D +
          "cs0-claude-signin.md option A2 and its '## Cards' (follow it). Cause (cs0 Evidence 1-5, VERIFIED on Ryzen): trellisd "
          "and aux run as Windows SYSTEM; Cheng's C:\\Users\\winuser\\.claude has a login, SYSTEM's "
          "C:\\Windows\\System32\\config\\systemprofile\\.claude has none. Every agent's claude is started by trellisd (serve_egress.go:46 -> egress/bridge.go:27-28; claudebridge.go:228-262) "
          "with its env minus ANTHROPIC_* / CLAUDE_CODE_* (childEnv, claudebridge.go:210-224), so it reads the login of trellisd's "
          "account; aux is that same account (servePrincipal, core/cmd/trellisd/main.go:709-720). So aux makes the login: "
          "the runner sets no HOME, USERPROFILE or CLAUDE_CONFIG_DIR of its own, and on a system install it lands in "
          "systemprofile\\.claude, where the SYSTEM-run worker reads it. No core file: the bridge already uses that login, next "
          "request (Evidence 9). " + TR("trail skeleton aux/packages/mission/src/welcome/api.ts",
                                                     "trail callers scrubbedClaudeEnv"),
          "Tests first (red on main, quote). A fake claude script prints the lines of cs0 Evidence 17 (a claude.ai/oauth/authorize "
          "link, then 'Paste code here if prompted >') and writes a marker file when it reads a code. claude_login.test.ts + "
          "api.test.ts: (a) start returns the "
          "link; (b) a posted code reaches the fake's stdin and status turns ready; (c) the runner and the status check get the "
          "same env (no ANTHROPIC_* / CLAUDE_CODE_* inherited, same HOME / USERPROFILE); (d) the code never appears in the log; "
          "(e) timeout and cancel kill the process; a second start -> 409. errors_e1.test.ts: (f) a 401 on the "
          "Claude plan profile names the machine and points at Welcome.",
          "Build. claude_login.ts, the runner: `claude auth login --claudeai` always (never Console billing), command and env from "
          "api.ts's resolveClaudeCommand and scrubbedClaudeEnv (api.ts:56, :78-104; export and share them, do not copy); plain "
          "pipes, no terminal; one login at a time; find the first https://claude.ai/ URL anywhere in stdout (never match a whole "
          "line: the words change); write the code to stdin and close it; kill after 10 minutes and on cancel; "
          "log only start, url-shown, done(rc), timeout (never stdin or the code); after exit rerun `claude auth status` and "
          "return its line. api.ts routes (same auth as the other Welcome routes): POST /mission/api/welcome/claude/login -> "
          "{state:'waiting_code', url} (409 if one runs); POST .../claude/login/code {code} -> {state:'signed_in'|'failed', line}; "
          "DELETE .../claude/login cancels; GET .../claude/status stays. Hints (api.ts:173, :184, :196), cs0 Verdict words: "
          "'Claude is not signed in for Kheira yet. Kheira runs as its own Windows account, so your own Claude sign-in on this PC "
          "does not count.'; signed in: the cs0 'Done' line with the plan from auth status. errors.ts 401 (errors.ts:374-378): "
          "'Claude is not signed in for Kheira on <machine>, or the sign-in has expired. Open Welcome on that machine and press "
          "Sign in to Claude.' hint 'Welcome > Claude > Sign in to Claude.'",
          "OPEN (cs0 does not settle; build the default, say so in the handoff): 1. the code passes through Kheira's page (cs0 "
          "point 2): yes, A2 needs it (SYSTEM has no terminal). 2. <machine>: claudePlanStop has no machine name: use "
          "os.hostname() of the agent's process (agent and bridge share a machine, Evidence 8-10; GUESS until the live check). "
          "3. Minions (point 3): Overlord only. 4. claude.exe in a user folder (point 4): not here. 'All three agents' is the "
          "live check (cs1b)."],
   test="fake-claude tests (a)-(e) and errors_e1 (f) from cs0 '## Cards', all red on main",
   out="the Welcome page (cs1b); any core file or vault entry (A1, not picked); minion sign-in; the claude.exe path (point 4)."),
 C(key="bk1a", kind="build", who="t3-claude", pts=5, wave=9, after=["bk0"], item="9", owner=True, tier="complex",
   go="bk0 option A: each machine backs itself up to its own disk, sealed to ONE owner key for the whole fleet; O2 no off-machine "
      "copy for now (one [backup] target line later); O4 browser profiles left out; O5 only the keys encrypted, as today.",
   title="v1.3.2 bk1a: role-aware backup and restore (Overlord and minion), vault and aux files, one fleet owner key",
   owns=["core/internal/backup/backup.go", "core/internal/backup/backup_test.go", "core/internal/backup/restore.go",
         "core/internal/backup/restore_test.go", "core/internal/backup/format.go", "core/cmd/trellisd/backup.go",
         "core/cmd/trellisd/backup_test.go", "core/cmd/trellisd/restore.go", "core/cmd/trellisd/restore_test.go", LEARN],
   accept=ACC(go=True),
   steps=["Why, item 9 (Cheng 17 Dec: \"the backup should not be just for overlord but for both overlord and minion\"); design "
          + D + "bk0-backup-all-machines.md option A, Evidence 9-11, and its 'Restore order on one machine' (follow it). "
          + TR("trail skeleton core/internal/backup/backup.go", "trail callers Run"),
          "Build: the same backup run on both roles (Overlord saves the realm key, a minion its pin + highest epoch); add the "
          "vault (data key sealed to the owner key), core config, aux config (agents/*.toml, models.toml), learned skills, "
          "agent skills/notes, aux state files; manifest v stays 1 with a new role field (missing = overlord); new command "
          "`trellisd backup set-key <owner.pub>` so every machine seals to the one fleet owner key. Restore is role-aware, "
          "refuses while serve holds the ledger lock, opens the key first (wrong key writes nothing). Read core/internal/vault, "
          "do not change it; if a new exported unwrap is needed, stop and say so.",
          "Tests first (red on main, quote; temp state dirs, TRELLIS_AUX_CONFIG and --aux-state pointed at temp dirs in every "
          "test): minion backup + restore keeps role minion and the pin, writes no realm key (main errors at backup.go ~L233); "
          "a vault secret survives restore; a wrong owner key writes nothing; restore uses only the given aux dirs. The live "
          "read-only T3 run on scratch copies is the orchestrator's, after install."],
   test="minion round trip keeps role and pin; vault secret survives restore; wrong key writes nothing (fail on main)",
   out="aux schedule and the per-machine list (bk1b); fleet sync after a restore (bk1c); the page; off-machine copies."),
 C(key="oa1", kind="fix", who="t3-claude", pts=2, wave=9, after=["oa0"], item="14",
   title="v1.3.2 oa1: 'open app' typed in Agent Chat opens the Open app form (no app named), not a model turn",
   owns=[MI + "assist/chat_actions.ts", MI + "assist/chat_actions.test.ts", MS + "chat-cards.mjs",
         MS + "chat_cards_r198.test.mjs", LEARN],
   accept=ACC("mission"),
   steps=["Why, item 14, cause PROVEN in " + D + "oa0-open-app-chat.md: chat_actions.ts has no rule for words that name the "
          "Open app panel itself; NOT_AN_APP (~L107) makes 'app' never an app name and the last open rule (~L232-237) fires "
          "only for an app or address, so 'open app' falls to the model (~L238). operate.mjs is not needed. "
          + TR("trail callers pageActionOf"),
          "Tests first, quoted from oa0 (red on main, quote; adapt helper names to the file's real ones). chat_actions.test.ts "
          "'oa1: open app words open the Open app form, not a model turn': for each of 'open app', 'Open app', 'open an app', "
          "'open the app', 'please open app', 'open the open app panel': pageActionOf(said) is set, page_action 'open_app', "
          "args.app ''; unchanged: pageActionOf('open notepad').args.app is 'notepad'; 'open Changi' and 'open osiris' stay "
          "undefined. chat_cards_r198.test.mjs 'oa1: open_app with no app shows the form and presses nothing': on the file's "
          "fake page, run('open_app', {app: ''}) clicks the toggle once, Open zero times, and says 'Open app form is open'.",
          "Fix: in pageActionOf, before the open rule, read 'open [the|an|a] app[s]' / 'open [the] open app (panel|form)' / "
          "'show the open app form' (same polite head/tail and word cap) as open_app with app '' and say 'Opening the Open "
          "app form.'; in chat-cards.mjs open_app with an empty app clicks .open-app-btn only if aria-expanded is 'false' and "
          "answers 'The Open app form is open. Type an address and press Open.' Not a repeat bug: no gate."],
   test="the two oa0 tests: bare 'open app' words open the form; named app unchanged; empty-app action presses nothing else",
   out="hiding or showing the button; 'open <unknown name>'; the model's advice text (oa2, not cut)."),
 # ------------------------------------------------------------------ wave 10
 C(key="cs1b", kind="build", who="t3-claude", pts=2, wave=10, after=["cs1a"], item="18", owner=True, tier="normal",
   go="Cheng 18 Dec, 'Go' then 'All'; for cs1 his own words 'Go with A2 for claude subscription' (A2, 18 Dec; replaces his A1 "
      "pick): the Welcome half of cs0 option A2, the Overlord's Welcome only (cs1 as cut in cs0).",
   title="v1.3.2 cs1b: Welcome 'Sign in to Claude' (link, paste the code) over cs1a's aux routes; Claude Code keeps the login",
   owns=[MS + "welcome.mjs", MS + "welcome.html", MS + "welcome.test.mjs", LEARN],
   accept=ACC("mission"),
   steps=["Why, item 18; design " + D + "cs0-claude-signin.md option A2. Kheira runs as Windows SYSTEM, whose .claude had no "
          "login (cs0 Evidence 1-5); cs1a made aux run Claude Code's own `claude auth login --claudeai` as that account, so the "
          "login lands where the SYSTEM-run worker reads it. cs1a's routes: POST /mission/api/welcome/claude/login -> "
          "{state:'waiting_code', url} (409 if one runs); POST .../claude/login/code {code} -> {state:'signed_in'|'failed', "
          "line}; DELETE .../claude/login cancels; GET .../claude/status. The page only shows the link and passes the code; it "
          "stores nothing. Today's Claude row: ensureClaudeUi / renderClaudeAuth / fetchClaudeStatus (welcome.mjs ~L660-740). "
          + TR("trail skeleton aux/packages/mission/static/welcome.mjs", "trail ask 'welcome claude status hint'"),
          "Tests first in welcome.test.mjs over a fake fetch (red on main, quote): not signed in shows 'Claude is not signed in "
          "for Kheira yet. Kheira runs as its own Windows account, so your own Claude sign-in on this PC does not count.' and a "
          "'Sign in to Claude' button; the button posts start and shows the link; 'Finish sign-in' posts the pasted code once "
          "and shows the signed-in line; the code is not left in any page state or storage after the post; 'failed' shows the "
          "wrong-code line; a timeout shows the timed-out line; leaving or cancelling sends DELETE.",
          "Build, cs0 Verdict words exactly: after the button '1. Open this link and sign in with your Claude account: <link>  2. "
          "Claude shows a code. Copy it and paste it here.', box 'Paste the code', button 'Finish sign-in'; done 'Signed in to "
          "Claude (<plan>). Chat, missions and the planner use this sign-in. Kheira does not keep your password or token; Claude "
          "Code keeps the sign-in on this PC.'; wrong or old code 'That code did not work. Codes work once and only for a few "
          "minutes. Start again.'; 10 minutes with no code 'The sign-in timed out. Start again.' The link opens in a new tab. "
          "Page kit classes only; if the look needs welcome.css, stop and say so (cs0 does not list it).",
          "Live check (orchestrator, after Cheng's install yes; not this card): on Ryzen sign in from Welcome; Test-Path "
          "C:\\Windows\\System32\\config\\systemprofile\\.claude\\.credentials.json -> True; then one chat answer, one mission "
          "step and one plan on a Claude model, each with a ledger egress row on profile claude (also proves cs0 Evidence "
          "19-20). Open points: cs1a's OPEN list holds (code through the page: yes; Overlord only)."],
   test="welcome.test.mjs: start shows the link, the pasted code is posted once and not kept, signed-in / wrong-code / "
        "timed-out lines (red on main)",
   out="the runner, routes and 401 wording (cs1a); minion sign-in from the Overlord; other providers; welcome.css."),
 C(key="bk1b", kind="build", who="t3-claude", pts=2, wave=10, after=["bk1a", "f16"], item="9", owner=True, tier="normal",
   go="bk0 option A, the aux half (O2: no off-machine target set for now; the target line must work).",
   title="v1.3.2 bk1b: minions run the backup schedule; target, keep and 'off' work; Overlord lists each machine's last backup",
   owns=[AN + "wire_tail_overlord.ts", AN + "wire_tail_overlord.test.ts", AN + "missions.ts", AN + "missions.test.ts",
         AN + "config.ts", AN + "config.test.ts", MI + "backup/**", LEARN],
   accept=ACC("aux-node", "mission"),
   steps=["Why, item 9; design " + D + "bk0-backup-all-machines.md option A, Evidence 5-6 and 8. config.ts is in owns because "
          "an empty [backup] schedule becomes 'daily 03:00' (~L656), so 'off' must be added there (not in bk0's list). "
          + TR("trail callers createBackupSchedule", "trail ask 'backup_run per machine'"),
          "Build: a minion role starts the same schedule; aux.toml [backup] target and keep reach backup.run; schedule = 'off' "
          "turns it off; GET /mission/api/backup lists each machine's last backup from the backup_run events the Overlord "
          "already imports.",
          "Tests first (red on main, quote): aux.toml target reaches backup.run; a minion role starts the schedule; 'off' "
          "starts nothing; the list shows one row per machine with its last backup time."],
   test="target reaches backup.run; minion starts the schedule; 'off' works; per-machine last backup listed (fail on main)",
   out="the page (a later UI card); core (bk1a, bk1c)."),
 C(key="md0-b", kind="fix", who="t3-claude", pts=1, wave=10, after=["md0-a"], item="10", owner=True,
   go="md0-b as md0 proposed: once the prompt names the model, a built-in rule says answer from that line, never browse.",
   title="v1.3.2 md0-b: a built-in rule: asked which model it is, the agent answers from its model line and never browses",
   owns=[AR + "default_rules.ts", AR + "default_rules.test.ts", LEARN],
   accept=ACC("agent-runtime"),
   steps=["Why, item 10; " + D + "md0-own-model.md (md0-b): chat run 1 spent 70 s and run 2 250 s opening the fleet console "
          "to find its model, and run 2 offered a model that was not this chat's. md0-a (merged first) put the model line in "
          "every prompt. " + TR("trail callers withBuiltInRules"),
          "Test first in default_rules.test.ts (red on main, quote): withBuiltInRules output contains the rule; a prompt built "
          "with a model line and the rule carries both. Then add the line next to NEVER_FABRICATE_RULE, in plain words: if "
          "asked which model you are on, answer from the 'You are running on' line; never open a page or run a tool for it."],
   test="default_rules.test.ts: the answer-from-the-line rule is in withBuiltInRules (fails on main)",
   out="the model line itself (md0-a)."),
 # ------------------------------------------------------------------ wave 11
 C(key="bk1c", kind="build", who="t3-claude", pts=3, wave=11, after=["bk1a"], item="9", owner=True, tier="complex",
   go="bk0 option A, fleet sync after a restore (closes the T174 hole whatever the option).",
   title="v1.3.2 bk1c: fleet sync resumes after an Overlord or a minion is restored from an older backup",
   owns=["core/internal/fleetd/replicate.go", "core/internal/fleetd/replicate_test.go", "core/internal/fleetd/replicate_server.go",
         "core/internal/fleetd/replicate_server_test.go", "core/internal/fleetd/replicate_wire.go",
         "core/internal/fleetd/replicate_wire_test.go", LEARN],
   accept=ACC(go=True),
   steps=["Why, item 9; design " + D + "bk0-backup-all-machines.md Evidence 13 and restore order step 7: the Overlord answers a "
          "gap with its real head and the minion rewinds its cursor; a restored minion asks the Overlord for its own events "
          "after the backup's last seq and re-applies them before writing new ones. "
          + TR("trail skeleton core/internal/fleetd/replicate.go", "trail ask 'replicate gap cursor head'"),
          "Tests first, the two T2 cases (red on main, quote): an Overlord restored to an older head + a minion with a newer "
          "cursor: sync resumes; a minion restored to an older seq: its next event reaches the Overlord with an unbroken chain."],
   test="the two T2 restore-sync cases from bk0 (fail on main)",
   out="backup and restore themselves (bk1a); aux (bk1b)."),
 C(key="k62b", kind="build", who="t3-claude", pts=3, wave=11, after=["k62a", "k62d"], item="5", owner=True,
   go="k62d option A: the Overlord reply style on both chats with ONE shared style text (REPLY_STYLE stays the only copy); "
      "cap 1,500 chars per step answer, cut at a line end; one-line status lines stay as they are.",
   title="v1.3.2 k62b: the mission chat shows the agent's step answer with its Markdown (one reply style on both chats)",
   owns=[MI + "runner/step_loop.ts", MI + "runner/step_loop.test.ts", MI + "runner/progress.ts",
         MI + "runner/k62b_result_markdown.test.ts", MI + "assist/assist.ts", MI + "assist/assist.test.ts", LEARN],
   accept=ACC("mission"),
   steps=["Why, item 5 (Cheng 17 Dec: \"the respond style of overlord on both systems\"); evidence " + D + "k62a-reply-compare.md "
          "V1, decision " + D + "k62d-reply-style.md: both agents already get REPLY_STYLE (session_store.ts ~L225); the cause "
          "is the runner's one-line cut (step_loop.ts ~L711-718 'result:' post, progress.ts plainText ~L28-46). "
          + TR("trail callers plainText", "trail ask 'step result post mission chat'"),
          "Test first in k62b_result_markdown.test.ts (red on main, quote): a step whose answer is 'I compared them.\\n\\n| Mode "
          "| Time |\\n|---|---|\\n| Walk | 60 min |\\nStep done: yes' posts a chat text that still contains '\\n|---|---|\\n' and "
          "no 'Step done' line; an answer over 1,500 chars is cut at a line end. Then follow the text from say to what the "
          "mission chat GET returns with the real reporter; if something on the way flattens or clips it, stop and say which "
          "file. Action, progress and status lines stay one line.",
          "Drop 'Start your reply with your name only' from missionAgentPrompt (assist.ts ~L586); test: "
          "missionAgentPrompt('brief', 'hi') has no 'Start your reply with your name' (fails on main)."],
   test="a Markdown table in a step answer reaches the mission chat with its line breaks (fails on main); no name-only line",
   out="REPLY_STYLE text; the page; the planner (k62a-g2); the step check (k62a-g1); the chat persona head (k62c)."),
 C(key="k62c", kind="fix", who="t3-claude", pts=2, wave=11, after=["k62a", "k62d"], item="5",
   title="v1.3.2 k62c: the chat persona drops the old 'You have no tools' head on upgrade",
   owns=[AN + "agent_profiles.ts", AN + "agent_profiles.test.ts", LEARN],
   accept=ACC("aux-node"),
   steps=["Why, item 5; k62a V3 and k62d E6 (k62d '## Cards', k62c: split from k62b so the two share no file): "
          "upgradeAssistPersona (agent_profiles.ts ~L169) keeps an old head that contradicts the style and the tools. "
          + TR("trail callers upgradeAssistPersona"),
          "Test first (red on main, quote): upgradeAssistPersona of a persona 'You are the Trellis setup assistant. ... You "
          "have no tools; never claim to have changed anything.' followed by 'Kheira chat rules (r200-xxxxxxxx): ...' returns a "
          "persona without 'You have no tools'; a persona without the old head is unchanged."],
   test="upgradeAssistPersona drops 'You have no tools' (fails on main); a current persona is unchanged",
   out="the runner (k62b); the worker persona on the main machine (k62a V2, not proven)."),
 # ------------------------------------------------------------------ wave 12
 C(key="bk1d", kind="build", who="t3-claude", pts=5, wave=12, after=["bk1c"], item="9", owner=True, tier="complex",
   go="Cheng 'Go' then 'All' (18 Dec): every held build card of v1.3.2; bk1d is the minion half cut out of bk1c by the "
      "orchestrator because the builder proved it needs the ledger writer, schema and core startup.",
   title="v1.3.2 bk1d: a minion restored from an older backup takes back its own events from the Overlord before writing",
   owns=["core/internal/ledger/ledger.go", "core/internal/ledger/ledger_test.go", "core/internal/ledger/reapply.go",
         "core/internal/ledger/reapply_test.go", "schema/v1/fleet/kinds.json", "schema/v1/fleet/payloads/ledger.fetch.json",
         "schema/v1/fleet/payloads/ledger.fetch.reply.json", "core/internal/fleet/schema/kinds.json",
         "core/internal/fleet/schema/payloads/ledger.fetch.json", "core/internal/fleet/schema/payloads/ledger.fetch.reply.json",
         "core/internal/fleet/kinds_test.go", "core/internal/envelope/envelope.go", "core/internal/fleetd/replicate.go",
         "core/internal/fleetd/replicate_test.go", "core/internal/fleetd/replicate_server.go",
         "core/internal/fleetd/replicate_server_test.go", "core/internal/fleetd/replicate_wire.go",
         "core/internal/fleetd/replicate_wire_test.go", "core/internal/fleetd/minion.go", "core/cmd/trellisd/fleet.go",
         "core/cmd/trellisd/fleet_test.go", LEARN],
   accept=ACC(go=True, py="scripts/api_compat.py"),
   steps=["Why, item 9; design " + D + "bk0-backup-all-machines.md Evidence 13 and restore order step 7. bk1c (t_0b8e4e94) did "
          "the Overlord half (a gap is answered with the real head, the minion rewinds); its handoff proved the minion half "
          "needs files bk1c did not own. ledger.Writer has no way to keep an event's original seq/hash/ts (Append assigns "
          "its own and caches the head), there is no fetch kind, and the catch-up must run before the core writes. "
          + TR("trail skeleton core/internal/ledger/ledger.go", "trail callers Append", "trail callers startReplicator",
               "trail ask 'ledger batch import overlord minion'"),
          "Tests first (red on main, quote): un-skip T2b TestReplicateMinionRestoredOlderContinuesChain (replicate_test.go; "
          "red on bk1c as 'bad ledger.ack reply'); a ledger test where the new Writer method takes the events after head in "
          "order and keeps seq, hash and ts, and Head(), Read and Verify then show them; a fleetd test: Overlord holds 1..8, "
          "the minion restored at 5 fetches 6..8 and its next event is 9 with prev_hash = the Overlord's hash of 8.",
          "Tamper-refusal test (the hash-chained ledger; must fail on main): one fetched event with a changed payload, ts, "
          "or hash, a seq gap, or a prev_hash that is not the head is refused; nothing is written; Head() is unchanged.",
          "Build. ledger: one append-only Writer method (reapply.go) that, in one transaction, checks per event seq = head+1, "
          "prev_hash = head hash, node id is this ledger's, the hash recomputes (computeEventHash) and the payload matches "
          "payload_hash, then inserts it as it is and moves the cached head and the index; all or nothing. Schema: "
          "ledger.fetch (minion to Overlord, from_seq) and ledger.fetch.reply (the events, on the requester's inbox, "
          "like log.tail), in schema/v1/fleet and the embedded copy (TestEmbeddedSchemaMatchesRepo), the kind table test "
          "and envelope.go's known and privileged tables (core only). Overlord: answers from ImportedEvents for the "
          "asking minion only. Minion: when a link session opens, before the Replicator pushes, fetch after its head and "
          "re-apply; the start site (fleet.go serveFleet or minion.go session) runs it before the core appends.",
          "OPEN (build the default, say so): 1. secret events reach the Overlord without payload (Withhold, replicate.go): "
          "re-apply them with no payload if the hash still verifies; if Verify then fails, stop and say so. 2. a minion "
          "that already wrote past its backup seq: refuse, say so in plain words, rewrite nothing. 3. Overlord not "
          "reachable at start: carry on, catch up when the link opens; say if anything appends first. api_compat must "
          "stay OK."],
   test="T2b un-skipped; ledger re-apply keeps seq/hash/ts; a tampered or gapped event is refused and nothing is written",
   out="backup and restore themselves (bk1a); aux (bk1b); the Overlord half (bk1c, done)."),
 # ------------------------------------------------------------------ wave 13: the k62a gaps never carded (Cheng 19 Dec)
 C(key="k62e", kind="fix", who="t3-claude", pts=2, wave=13, after=["k62a"], item="5", owner=True, go=GO62,
   title="v1.3.2 k62e: Stop on a blocked mission answers 200 and ends it stopped (no E_INTERNAL, no stale 'running')",
   owns=[AN + "overlord_judge.ts", AN + "k62e_stop_blocked.test.ts", MI + "store/api.ts", MI + "store/store.test.ts",
         MI + "findings/consume.ts", LEARN],
   accept=ACC("aux-node", "mission"),
   steps=["Why, item 5; k62a-g3 (" + D + "k62a-reply-compare.md E3, 'Gaps found on the way'): POST /mission/api/<id>/stop "
          "answered E_INTERNAL 'appended ... but apply failed: cannot move from running: mission is blocked' while GET "
          "said running; after the call GET said blocked. " + TR("trail ask 'mission stop blocked state'",
          "trail callers stopRunningMission", "trail skeleton aux/packages/mission/src/store/api.ts"),
          "Read first (orchestrator's reading, NOT verified): overlord_judge.ts stopMission (~L249) takes the running path, "
          "cancelAll, then missions.transition; api.ts recordLocked (~L392) checks the move, awaits the ledger append, then "
          "applies; projection.ts change (~L306) throws 'cannot move from'. consume.ts (~L347) calls store.setState "
          "outside the api's serial queue, so the cancel can move the mission to blocked during the append. Prove or rule "
          "this out with a test before any fix; quote the proof.",
          "Tests first (red on main, quote both runs). k62e_stop_blocked.test.ts through the real stopMission: (a) a "
          "mission in blocked (a step block, not an approval) is stopped: 200 shape, ends failed with a stop reason "
          "(isStoppedReason true, the page shows it as Stopped); (b) a running mission that the findings consumer moves "
          "to blocked while the stop is in flight ends the same way, never E_INTERNAL; (c) GET after (b) never says "
          "running. store.test.ts: an apply that fails after the append leaves the store and ledger agreeing.",
          "Build the smallest fix that turns (a)-(c) green. Not a repeat bug: no gate.",
          "OPEN (build the default, say so): 1. where to fix: default = the stop re-reads the state after cancelAll and "
          "moves from the state it then finds, inside the api's serial queue; consume.ts only if the test shows the race "
          "is there. 2. an approval block still refuses Stop (APPROVAL_REFUSAL) as today. 3. no new 'stopped' state: "
          "stopped stays failed with a stop reason."],
   test="a blocked mission is stopped with 200 and ends stopped; a stop racing a block never gives E_INTERNAL (red on main)",
   out="the step check (k62g); the planner (k62f); the page's Stop button; projection.ts move rules."),
 C(key="k62f", kind="fix", who="t3-claude", pts=3, wave=13, after=["k62a"], item="5", owner=True, go=GO62,
   title="v1.3.2 k62f: a plain question with no app is planned as one chat-only answer step, not an app step",
   owns=[MI + "plan/turn.ts", MI + "plan/turn.test.ts", LEARN],
   accept=ACC("mission"),
   steps=["Why, item 5; k62a-g2 and V8 (" + D + "k62a-reply-compare.md): 2 of 2 missions with objective 'Compare driving, "
          "cycling and walking for a 5 km trip in a city: time, cost and effort.' and apps [] stayed draft with plan_error "
          "'I could not plan this mission: step 1 uses http://127.0.0.1:3000 which is not in the mission's apps.' (turn.ts "
          "~L1015). Why the planner chose OSIRIS is NOT PROVEN. " + TR("trail skeleton aux/packages/mission/src/plan/turn.ts",
          "trail callers planningPrompt", "trail ask 'chat-only answer step plan'"),
          "Read the planner prompt of run M-A4-r1 first and quote it in the handoff: " + D + "k62a/run-20261217T220638Z/"
          "M-A4-r1.*. The orchestrator found only the mission record there (objective, apps [], plan_error), no prompt; "
          "if so, rebuild it with planningPrompt (~L374) from that record in a test, quote it, and name the line that "
          "brings the app address in (open tabs, machine apps, an example). If the cause is not in turn.ts, STOP and say "
          "which file; build nothing.",
          "Test first in turn.test.ts (red on main, quote): a mission with no systems and objective 'Compare driving, "
          "cycling and walking for a 5 km trip' plans no step with an app address: one chat-only answer step; unchanged: "
          "a mission whose apps hold OSIRIS still gets its app steps.",
          "Build the fix in turn.ts at the line the prompt step named.",
          "OPEN (build the default, say so): 1. a model that still answers with an app step for a no-app mission: default "
          "= replan once as one chat-only answer step, never a draft with no answer. 2. the wording of the chat-only "
          "step: the objective as written."],
   test="no-app objective 'Compare driving, cycling and walking for a 5 km trip' plans one chat-only step (red on main)",
   out="the step check (k62g); the stop path (k62e); the reply's look (k62b, done); Overlord chat routing."),
 C(key="k62g", kind="fix", who="t3-claude", pts=3, wave=13, after=["k62a", "k62b"], item="5", owner=True, go=GO62,
   title="v1.3.2 k62g: a mission step the agent did is not left 'not confirmed' (log the check, red test, then fix)",
   owns=[MI + "runner/step_loop.ts", MI + "runner/steps.ts", MI + "runner/step_loop.test.ts", MI + "runner/steps.test.ts",
         LEARN],
   accept=ACC("mission"),
   steps=["Why, item 5; k62a-g1 and V4 (" + D + "k62a-reply-compare.md): round 1 blocked the load step 3 of 3 ('cannot "
          "confirm that The map is on screen and the page has finished loading', M-A1-r1; M-A3-r1 page 'page \"OSIRIS — "
          "...\"; button \"Search\"'), round 2 confirmed it 3 of 3; M-A3-r2 left a search step 'not confirmed yet' after "
          "'the map jumped to it'. Why the check said no is NOT PROVEN. " + TR("trail skeleton aux/packages/mission/src/"
          "runner/step_loop.ts", "trail callers confirmDoneWhen", "trail ask 'step check port.confirm lenient'"),
          "Diagnose first: in check (step_loop.ts ~L504) log one line per check with done_when, the page lines read, "
          "confirmDoneWhen's answer and port.confirm's input and answer (orchestrator, not verified: grep finds no "
          "production port.confirm, only tests; say which is true). Replay the k62a page lines quoted above through "
          "check and quote the log.",
          "Tests first, written from that log (red on main, quote): the named done_when with the M-A3-r1 page read is "
          "confirmed, or the case the log shows wrong. If no failing test can be named after diagnosing, STOP: hand the "
          "log in and build nothing.",
          "Fix in step_loop.ts / steps.ts only. Read " + D + "sc0-step-check.md B1 first: the approval ttl refusal is "
          "B1's (owner_ask.ts), not this card's; do not touch its files.",
          "OPEN (build the default, say so): 1. a done_when only a picture can show (a map canvas): default = the agent's "
          "'Step done: yes' counts when the page shows the app open and no failure (as lenient does). 2. keep the log "
          "line: default yes, one line, no page text over 160 chars."],
   test="the step check case named from the logged check of a k62a load step (red on main), or a stop with the log",
   out="the planner (k62f; no bare 'open and wait' rule here); the stop path (k62e); typing approval (sc0 B1)."),
 # ------------------------------------------------------------------ wave 14 (3 factory cards per wave: k62h after k62c)
 C(key="k62h", kind="fix", who="t3-claude", pts=2, wave=14, after=["k62a", "k62c"], item="5", owner=True, go=GO62,
   title="v1.3.2 k62h: the main machine's mission agent gets the worker persona and the pane rules",
   owns=[AN + "agent_profiles.ts", AN + "agent_profiles.test.ts", AN + "fleet.ts", AN + "fleet.test.ts", LEARN],
   accept=ACC("aux-node"),
   steps=["Why, item 5; k62a 'Cards' item 3 and V2 (" + D + "k62a-reply-compare.md E1): mission steps on n-local run on "
          "agent overlord ('You are the Trellis overlord planner ...', Role tester, 16 toolsets), not on WORKER_PERSONA "
          "(agent_profiles.ts ~L94); fleet.ts selfAgent (~L274) picks overlord because worker.toml has no core account. "
          "Whether this changes the wording is NOT PROVEN (V2). " + TR("trail callers selfAgent",
          "trail ask 'overlord profile persona upgrade'", "trail callers WORKER_PERSONA"),
          "Test first (red on main, quote): the system prompt built for a main-machine mission step turn contains "
          "WORKER_PERSONA or the same pane rules as PANE_HELP; the Overlord chat persona (overlord-assist) is unchanged.",
          "Build: one copy of the text (import PANE_HELP / WORKER_PERSONA, never paste it).",
          "OPEN (build the default, say so): 1. how: default = the overlord profile persona gets the worker pane rules "
          "on install and upgrade (idempotent, like upgradeAssistPersona); no new core account. 2. the before/after "
          "measure with the A1-A4 asks is the orchestrator's on Ryzen after install, not this card."],
   test="the main-machine mission step system prompt carries WORKER_PERSONA or the PANE_HELP rules (red on main)",
   out="the chat persona (k62c, done); the 'name only' line (k62b, done); the step check (k62g)."),
 # ------------------------------------------------------------------ wave 15 (Cheng 19 Dec 'Go with 1': two diagnose-first cards from the Ryzen v1.3.2 runs; disjoint files)
 C(key="k62i", kind="fix", who="t3-claude", pts=3, wave=15, after=["k62h"], item="5", owner=True, go=GO62I,
   title="v1.3.2 k62i: typing into a page in a mission is not refused with 'could not ask the owner' (diagnose first)",
   owns=[AT + "owner_ask.ts", AT + "owner_ask.test.ts", LEARN],
   accept=ACC("tools"),
   steps=["Why (Ryzen v1.3.2, 19 Dec, mission_cards_ryzen.py steps, Supervisor mode, plan approved once). Real runs, quote the lines: "
          "~/.cache/mission-cards-ryzen/20261219T151129-steps/chat.txt and 20261219T160644-steps/chat.txt: \'Step 2 of 4 · Set route start to "
          "Marina Bay Sands (typed \'Marina Bay Sands\' into e56 and submitted) -> failed: error approval_denied: not done: could not ask the owner "
          "(broker: app.act ttl_s is fixed at 15m0s)\'. Clicks and plain typing (no submit) on the same page were ok; the same text came for a "
          "shell step (card run 20261219T161000-cards: E_POLICY_FORBID exec.run \'hostname\' ... could not ask the owner). "
          "Which of three causes it is, is NOT PROVEN: (a) the ask is built wrong, (b) the plan approval was meant to cover typing, (c) "
          "Supervisor mode has nobody to ask. " + TR("trail ask 'app.act approval broker ttl'", "trail callers askOwnerToRun",
          "trail callers askOwner", "trail skeleton aux/packages/tools/src/owner_ask.ts"),
          "REPRODUCE (step 1) on Ryzen with a real run and quote it: the two stamps above are real v1.3.2 runs (quote the line and the stamp). "
          "Add one real run from the broker itself: ryzen-test.sh the core broker test (appact_test.go ~L203-212, 'ttl_s other than 900 is "
          "refused') and quote the refusal. Do not start a mission yourself; if you need a fresh live run ask the orchestrator in the handoff.",
          "VERIFIED vs GUESS (step 2), in the handoff, line by line. The orchestrator's reading (NOT verified, check it): the browser-tab ask "
          "goes mission/src/browserext/service.ts askOwner (~L1387) -> aux-node panes.ts extOwnerApprove -> tools owner_ask.ts askOwnerToRun, "
          "which sends escalate op app.act with ttl_s = OWNER_ASK_WAIT_MS/1000 = 120 (owner_ask.ts L10, L89); core/internal/broker/service.go "
          "(~L222) refuses any app.act ttl_s other than 900 (appActTTL, appact.go). The pane's own ask (pane/src/controller/act.ts ~L1052) "
          "sends 900, so it works. If this is right it is (a) and plan approval or Supervisor mode never come into it. Also read "
          "tools/src/fleet_work.ts and mission/src/assist/approvals.ts for any ask path that skips the ask in an approved plan, and say what you found.",
          "RED TEST (step 3) first (fails on main for the real cause, quote the failing run): in owner_ask.test.ts the escalate call of "
          "askOwnerToRun carries a ttl_s the broker accepts (900) for a terminal ask and a browser-tab ask, while the local wait the owner sees "
          "(wait_ms in the notice) stays as it is. The test must name the real cause you proved in step 2, not this reading.",
          "FIX (step 4) at the line step 2 proved: smallest change in owner_ask.ts. Keep a test that a password, payment or one-time-code field is "
          "still refused (browserext/service.ts ~L1258 'never types into a password'): you may not own that file, so run the existing "
          "browserext test for it on Ryzen and quote it. If the cause is NOT in owns (core broker, service.ts, panes.ts, the plan approval "
          "rules), STOP: build nothing, write in result.json which file and why, and do not widen owns. Report any file outside owns and stop.",
          "OPEN (build the default, say so): 1. a typing step with no approved plan still asks the owner (Supervisor mode: the ask is made and "
          "answered or times out; it is not auto-granted). 2. a password field is never written by an agent. 3. no plan-approval auto-grant "
          "unless step 2 proves the design said so."],
   test="owner_ask.test.ts: the app.act escalate from askOwnerToRun carries ttl_s 900 for a terminal and a browser-tab ask (red on main)",
   out="the core broker (Go); the pane's own ask (act.ts); the step check (k62g); plan approval rules; the password refusal (kept, not changed)."),
 C(key="k62j", kind="fix", who="t3-claude", pts=3, wave=15, after=["cz1", "k62g"], item="5", owner=True, go=GO62I,
   title="v1.3.2 k62j: the card page check ignores a clock and counts text-box values (diagnose first)",
   owns=[MI + "runner/card_loop.ts", MI + "runner/card_evidence.test.ts", LEARN],
   accept=ACC("mission"),
   steps=["Why (Ryzen v1.3.2, 19 Dec, mission_cards_ryzen.py cards). Real runs, quote the lines: 20261219T151702-cards/chat.txt \'Card 1 not "
          "done: G1 ok The report gives page_title, map_ready, G2 x The page shows the reported result (not on the page as you quoted it: "
          "\'ZULU 07:18:58Z\')\' (the quote was a LIVE CLOCK that had moved on by the time of the check); and "
          "20261219T161000-cards/chat.txt \'Card 2 not done: G1 ok ... G2 ? The page shows the reported result (the page does not show "
          "origin=Marina Bay Sands outside a text box, so this result cannot be tied to the card's inputs...\' (the route start and "
          "destination show only in text boxes). Same folders hold mission.json. " + TR("trail ask 'card gate page shows the reported result'",
          "trail skeleton aux/packages/mission/src/runner/card_loop.ts", "trail callers checkMatch", "trail ask 'card_evidence page_matches_answer'"),
          "REPRODUCE (step 1) with the real data: both stamps are real Ryzen v1.3.2 runs (quote them). Read both mission.json files (the card, "
          "its gates, the report and its evidence lines) and replay each through checkMatch (card_loop.ts ~L205) in a test with the page lines "
          "the run saw (chat.txt 'The page shows: ...'); run it on Ryzen only (ryzen-test.sh) and quote the verdict it gives today.",
          "VERIFIED vs GUESS (step 2), line by line, in the handoff. The orchestrator's reading (NOT verified, check it): (a) checkMatch "
          "(card_loop.ts ~L200-232) needs each quoted line on a fresh page read, so a quoted clock line cannot match once the clock ticks; "
          "valueShown/confirmedText have no rule for values that change on their own. (b) checkMatch drops lines starting textbox/searchbox/"
          "combobox before matching and answers 'unsure' for an input the page shows only in a box (the cz0 decision of 18 Dec, open point 3: "
          "'only the owner can tie that result to the card'), and that unsure blocks the card as gate_unmet. Note this is the owner's earlier "
          "decision: Cheng 19 Dec asks that text-box values count as page text for the card's own inputs; say so in the handoff and build that.",
          "RED TEST (step 3)S first in card_evidence.test.ts (fail on main, quote the failing run): (1) a report whose only quoted line is a clock "
          "or counter that has since changed is not 'no' because of that line, and a reported value never counts as proved by a clock/counter "
          "line; (2) a card input that the page shows only as a text-box value counts as shown (verdict yes, not unsure). KEEP these two "
          "green tests: (3) a reported result that is NOT on the page is still unmet ('no'), and (4) a result number found only in a text box or "
          "only in a clock line is still not proof of the result.",
          "FIX (step 4) in card_loop.ts only: treat a line that changes on its own (clock like 07:18:58Z, a ticking counter) as never proof and never "
          "a failure by itself; read a text box value as page text for inputs only, not for the reported result. Never loosen the check so a "
          "wrong result passes. If the cause is not in owns (card/accept.ts, card/types.ts, the planner prompt cards_prompt.ts that tells the agent "
          "what to quote), STOP: build nothing, write in result.json which file and why, and do not widen owns. Report any file outside owns and stop.",
          "OPEN (build the default, say so): 1. how a changing line is told: default = a time of day, or a number on a line the runner read twice "
          "that differs between the two reads; no list of site names. 2. a quoted changing line in the report: default = ignored, the other quoted "
          "lines decide; if none remain, 'unsure' not 'no'."],
   test="card_evidence.test.ts: a quoted clock line is not proof or failure, and an input shown only in a text box counts (red on main); a result not on the page stays unmet",
   out="the step check (k62g); the stop path (k62e); the planner and cards_prompt.ts; accept.ts rules; the typing approval (k62i)."),
 # ------------------------------------------------------------------ wave 16 (Cheng 19 Dec 'Open a card and check why the claude subscription fail'; diagnose first)
 C(key="k62k", kind="fix", who="t3-claude", pts=3, wave=16, item="5", owner=True, go=GO62K,
   title="v1.3.3 k62k: Claude Opus 5.5 on the Claude account fails every request with a 400 about cache_control (diagnose first)",
   owns=[CB + "claudebridge.go", CB + "claudebridge_test.go", CB + "sse.go", LEARN],
   accept=ACC(go=True),
   steps=["Why (Ryzen v1.3.2, 19 Dec). After the owner set the agents to model claude-opus-5-5[1m] (provider claude, api anthropic-messages, "
          "egress_profile claude; C:\\ProgramData\\Trellis\\auxconf\\models.toml and agents\\overlord.toml, overlord-assist.toml, worker.toml, set 19 Dec "
          "5:02 pm), EVERY Overlord chat request fails, even the one-word ask 'Reply with the single word: ready'. The chat answer is exactly: "
          "'The model stopped answering (400 {\"error\":{\"message\":\"API Error: 400 A maximum of 4 blocks with cache_control may be provided. "
          "Found 5.\",\"type\":\"unknown\"},\"type\":\"error\"}), so the answer was not finished.' stop_reason error, 6-17 s per try. Real runs "
          "(quote): ~/.cache/vision-probe-plain/p1.jsonl (the one-word ask) and ~/.cache/vision-probe-*/v1.jsonl (the vision ask). "
          "Before 5:02 pm the Nous models answered fine (OSIRIS, 19 Dec). The Ryzen backups agents\\overlord-assist.toml."
          "bak-20261217-claude and background.toml.bak-20261217-cap show the claude model was tried on 17 Dec too: check whether the same error "
          "was seen then and say what you found. "
          + TR("trail ask 'claude bridge request body cache_control'", "trail skeleton core/internal/claudebridge/claudebridge.go",
               "trail callers parseRequest", "trail ask 'egress profile claude anthropic messages'"),
          "REPRODUCE (step 1) on Ryzen with a real request through the Claude bridge, and quote the response. Only on Ryzen "
          "(ryzen-test.sh / kheira-accept): send the one-word ask through the installed bridge path on Ryzen as the "
          "orchestrator allows (ask the orchestrator in the handoff for a live run; never install or restart Kheira). Quote the request the bridge received and the response. If you cannot reproduce it, say so and stop.",
          "VERIFIED vs GUESS (step 2), in the handoff, line by line. The orchestrator's lead (NOT verified, prove or rule out): there is no "
          "cache_control string anywhere in the repo's own source; it exists only in the vendored pi-ai library (@earendil-works/pi-ai/api/"
          "anthropic-messages), used by aux/packages/agent-runtime/src/sub_agent.ts, steer.ts, lane.ts and the turn runner. The request goes "
          "through core/internal/claudebridge/claudebridge.go: parseRequest (~L111-170) turns the Anthropic Messages body into frames for "
          "'claude -p --input-format stream-json ... --tools \'\' --system-prompt-file ...' (argv ~L186), the native claude CLI on the "
          "subscription login. Guess: pi-ai marks some content blocks with cache_control, the bridge forwards the frames, the CLI adds its own "
          "markers, the total reaches 5 and the API limit is 4. Prove it by logging the count of cache_control blocks per part (system, tools, each message) in the body the bridge receives and in the frames it hands to the CLI. If the count "
          "in the body is 4 or fewer and the CLI adds the rest, or if it is some other cause, say so plainly.",
          "RED TEST (step 3) first in claudebridge_test.go (fails on main for the real cause, quote the failing run; Go tests only through "
          "ryzen-test.sh go): the frames the bridge sends carry at most 4 cache_control blocks for a body shaped like the real pi-ai request "
          "(copy the real counts you proved in step 2, not this lead), and the system prompt and message text are otherwise unchanged. The test "
          "must name the real cause you proved, not the lead above.",
          "FIX (step 4) at the line step 2 proved: smallest change in claudebridge.go (or sse.go if the error text path is the cause). Keep every existing bridge test green."
          " If the cause is NOT in owns (the vendored pi-ai library, "
          "the agent-runtime callers sub_agent.ts, steer.ts, lane.ts, the turn runner, the egress profile, models.toml, or the claude CLI itself), STOP: build nothing, write in result.json which file and why, and do not widen owns. Report any file outside owns and stop.",
          "OPEN (build the default, say so): 1. where cache_control is cut: default = in the bridge, before the frames go to the CLI, keeping the "
          "last blocks (the newest are the ones worth caching); never reorder or drop message text. 2. a body with 4 or fewer is passed through "
          "byte for byte."],
   test="claudebridge_test.go: the frames sent to the CLI carry at most 4 cache_control blocks for a pi-ai shaped body (red on main), text unchanged",
   out="the vendored pi-ai library; agent-runtime callers; models.toml and agent toml on Ryzen; any install or restart of Kheira on Ryzen"),
  # ------------------------------------------------------------------ wave 17 (Cheng 19 Dec 'resolved in v1.3.3 before it get installed'; diagnose first)
  C(key="k62l", kind="fix", who="t3-claude", pts=3, wave=17, after=["k62k"], item="5", owner=True, go=GO62L,
    title="v1.3.3 k62l: Claude Opus 5.5 on the Claude account still fails: 400 cache_control ttl 1h after 5m (diagnose first)",
    owns=[CB + "claudebridge.go", CB + "claudebridge_test.go", CB + "sse.go", LEARN],
    accept=ACC(go=True),
    steps=["Why (Ryzen v1.3.3 installed 19 Dec, after k62k merged at b15aa044). k62k fixed the first error ('A maximum of 4 blocks with cache_control may be "
           "provided. Found 5') by forwarding at most 1 cache marker (capCacheMarkers in claudebridge.go). With the Overlord on model claude-opus-5-5[1m] "
           "(provider claude, api anthropic-messages, egress_profile claude) the one-word ask 'Reply with the single word: ready' now fails 3 of 3 times with a "
           "DIFFERENT 400: \"API Error: 400 messages.4.content.0.cache_control.ttl: a ttl='1h' cache_control block must not come after a ttl='5m' "
           "cache_control bloc[k]...\" (text cut by the chat). Real runs (quote): ~/.cache/claude-retest/r1.jsonl, r2.jsonl, r3.jsonl. Use the capture-server "
           "method k62k's result.json described (the real claude CLI against a local capture server). "
           + TR("trail ask 'claude bridge cache_control marker'", "trail skeleton core/internal/claudebridge/claudebridge.go",
                "trail callers capCacheMarkers"),
          "REPRODUCE (step 1) on Ryzen through the installed bridge (ryzen-test.sh / kheira-accept; ask the orchestrator in the handoff for a live run; never "
          "install or restart Kheira). Send the one-word ask, quote the request the bridge received and the response. Then capture the exact request the bridge hands to "
          "the native claude CLI AND the request the CLI sends on (capture server) and list, in order, every cache_control block with its place (system, tools, "
          "message index, content index) and its ttl. If you cannot reproduce it, say so and stop.",
          "VERIFIED vs GUESS (step 2), in the handoff, line by line. The orchestrator's lead (NOT verified, prove or rule out): the bridge forwards one pi-ai "
          "cache_control marker (ttl 1h or none) in the message frames, the native CLI puts its own ttl 5m markers on its blocks, so after the cap the order of ttl "
          "values is wrong (a 1h block after a 5m block); messages.4 would be the forwarded marker block. Prove it with the ttl sequence of all cache_control blocks "
          "in the captured request. If the real cause is another one, say so plainly.",
          "RED TEST (step 3) first in claudebridge_test.go (fails on main for the real cause, quote the failing run; Go tests only through ryzen-test.sh go): "
          "for a body shaped like the real request, the cache_control blocks the bridge hands to the CLI never put a ttl 1h block after a ttl 5m block "
          "(copy the real sequence you captured), and the text is otherwise unchanged. Keep k62k's tests green: a body with 1 marker or none passes byte for byte, "
          "and forwarded markers never exceed the budget.",
          "FIX (step 4) at the line step 2 proved: smallest change in claudebridge.go (or sse.go if the error text path is the cause). Weigh with the captured evidence, "
          "do not pick from the lead: strip the ttl from the forwarded marker, drop the forwarded markers entirely (native adds its own 3), or move the marker. Show the "
          "ttl sequence of all cache_control blocks before and after the fix, from a real capture, and one real ask answered. Keep every existing bridge test green. "
          "If the cause is NOT in owns (the vendored pi-ai library, agent-runtime callers, the egress profile, models.toml, or the claude CLI itself), STOP: build nothing, "
          "write in result.json which file and why, and do not widen owns. Report any file outside owns and stop.",
          "OPEN (build the default, say so): which marker survives: default = the one the evidence shows is valid in the CLI's own order; never reorder or drop message text."],
   test="claudebridge_test.go: no ttl 1h cache_control block after a ttl 5m one in what the bridge sends to the CLI, for a pi-ai shaped body (red on main); a body with 1 marker or none passes byte for byte",
   out="the vendored pi-ai library; agent-runtime callers; models.toml and agent toml on Ryzen; any install or restart of Kheira on Ryzen; effibit01"),
  # ------------------------------------------------------------------ wave 18 (Cheng 19 Dec 'verify the outcomes, not each step'; design + fix, diagnose first)
  C(key="k62m", kind="fix", who="t3-claude", pts=5, wave=18, after=["k62l", "k62j"], item="5", owner=True, go=GO62M, tier="complex",
    title="v1.3.5 k62m: a mission is checked on its outcome and the agent's action record, not step by step (diagnose first)",
    owns=[MI + "runner/card_loop.ts", MI + "runner/steps.ts", MI + "runner/step_loop.ts", MI + "runner/card_evidence.test.ts",
          MI + "runner/step_loop.test.ts", MI + "runner/steps.test.ts", MI + "runner/r175_r177_step_check.test.ts",
          MI + "runner/r146_stop_and_page_steps.test.ts", MI + "runner/r197_modes.test.ts", LEARN],
    accept=ACC("mission"),
    steps=["Why (Ryzen v1.3.3/v1.3.4, 19 Dec; ~/.cache/mission-cards-ryzen/<stamp>/chat.txt + mission.json). (1) 20261219T204911-steps: step 2 stopped "
           "although the log says 'clicked e1127 -> ok' on Marina Bay Sands; the page read shows only 'textbox \"Choose a start\"' (the value is inside the box). (2) "
           "20261219T190730-steps: step 2 stopped, the agent had set 'Singapore' (wrong place). (3) 20261219T205330-cards: card 1 gate_unmet, G1 'app_loaded should be a boolean, "
           "the report says \"LIVE\"', G2 page_title not found. (4) 191149-cards, 175748-cards: similar. Code: card_loop.ts checkMatch/KIND_OK; "
           "steps.ts confirmDoneWhen; step_loop.ts the stop. "+ TR("trail callers checkMatch"),
           "THE DESIGN (build exactly this). A: NO per-step gate; a step is never blocked for 'not confirmed'; only the OUTCOME is checked (card gate; steps mission: one check at the end). B: ANTI-FABRICATION BY RECEIPT, cheap, not strict: compare the agent's action record (logged lines like 'typed \"X\" into e56 -> ok', "
           "'clicked e1127 -> ok') with what its reply CLAIMS; each action it says it did (typed X, clicked Y, set Z) needs a matching OK action in the record; a claim with none is "
           "a fabrication and fails ('you said you typed X, the record shows no such action'). C: 'what I see' is verified in part: the lines the agent quotes as seen must be on a "
           "FRESH page read (checkMatch/outsideBoxes); clock lines ignored, a text-box value counted when the box is the app's only display (k62j, keep); not every word. D: 'unsure' never stops a mission: it passes on marked 'not fully checked' with the reason. Only a PROVEN mismatch fails: a claimed action not in "
           "the record, a quoted line not on a fresh page, or a wrong-type field the agent cannot fix. E: a wrong-type report field (e.g. 'LIVE' for a yes/no) goes back "
           "to the agent ONCE, naming field and type.",
           "REPRODUCE (step 1, diagnose first): replay the four failures from the stamps (real mission.json, chat.txt) through today's code; quote each verdict.",
           "VERIFIED vs GUESS (step 2), line by line in the handoff. The orchestrator did NOT read the exact failing quoted line of 205330-cards G2: you must, with the rule that "
           "rejected it. Same for the others.",
           "RED TESTS (step 3) first, failing on main (quote the run), one per point A-E (A: an unconfirmed step does not stop the run; B: 'typed X' claimed with no OK record fails, "
           "passes with it; C: quoted lines on a fresh page pass, a clock line is ignored, a box-only value counts; D: 'unsure' passes marked 'not fully "
           "checked'; E: a wrong-type field is sent back once, a second wrong answer fails). MUST ALSO PASS: an outcome truly absent (route not set, typing claimed with no record, quoted "
           "line not on the page) STILL fails: the lenient path lets no lie through.",
           "FIX (step 4), smallest change in owns, reusing checkMatch/outsideBoxes and the runner's record. Change a test only where it asserts the per-step stop (name it). If the cause or change is outside owns (card/accept.ts, card/types.ts, cards_prompt.ts, step_check.ts, pane or skill code), "
           "STOP, build nothing, say in result.json which file and why. OPEN (build the default, say so): a claimed action = typed/clicked/picked/set/selected plus a quoted or named "
           "target, matched to the record by target text, loosely."],
    test="card_evidence.test.ts and step tests: no per-step stop; a claim with no OK record fails; unsure passes marked; wrong-type field retried once (red on main); absent outcome still fails",
    out="card/accept.ts, card/types.ts, cards_prompt.ts, step_check.ts; pane and skill code; install, restart or live Ryzen run; effibit01"),
  # ------------------------------------------------------------------ wave 19 (k62m point D for cards: accept.ts was outside k62m's owns)
  C(key="k62n", kind="fix", who="t3-claude", pts=3, wave=19, after=["k62m"], item="5", owner=True, go=GO62N,
    title="v1.3.5 k62n: a card gate the runner could not tell is passed on as not fully checked, not blocked (diagnose first)",
    owns=[MI + "card/accept.ts", MI + "card/accept.test.ts", MI + "runner/card_loop.ts", MI + "runner/card_loop.test.ts", LEARN],
    accept=ACC("mission"),
    steps=["Why (k62m's result.json, t_9db30eaf, head 619c927361). k62m built design points A, B, C, E and D for steps only; D for cards needs card/accept.ts, which was outside its owns. "
           "Today a card gate the minion passes as 'unsure' (an unreadable page, only clock or counter quotes, an input the page does not show, owner or judge gates) is returned and then "
           "blocked by the overlord: accept.ts gateMiss (around L69, `if (g.met !== \"yes\")`) refuses any required gate that is not yes. Cheng's rule (design point D): a doubt never stops a mission alone. "
           "Code: find the exact files with trail. " + TR("trail ask 'accept a card report required gate met'", "trail callers gateMiss", "trail skeleton aux/packages/mission/src/card/accept.ts"),
           "THE CHANGE (build exactly this). accept.ts: a runner gate with met=unsure and its evidence is ACCEPTED as passed, marked 'not fully checked', with the reason (its evidence) shown to the owner in the card result. "
           "A PROVEN mismatch (met=no) still blocks. A gate with no evidence, a gate the agent only claims (by not runner), a missing gate and a wrong-type answer field behave as today. "
           "card_loop.ts: stop reworking or blocking an unsure gate on its own (card_loop.test.ts around L199 and L269 pin that an unsure gate is reworked or blocked: change those two tests and name them). "
           "Do NOT weaken k62m's receipt check: an action the agent claims (typed X, clicked Y) with no matching OK action in the record still fails.",
           "REPRODUCE (step 1, diagnose first): replay the real Ryzen card runs ~/.cache/mission-cards-ryzen/20261219T191149-cards and 20261219T175748-cards (mission.json, chat.txt) through today's acceptCard and card_loop; "
           "quote each gate's met value, its evidence and the verdict. Also read k62m's worktree result.json notes. If a run does not show an unsure gate refused, say so.",
           "VERIFIED vs GUESS (step 2), line by line in the handoff: which gates were unsure, why the runner could not tell, and that the block came from accept.ts gateMiss and not from elsewhere.",
           "RED TESTS (step 3) first, failing on main (quote the run; mission tests only through ryzen-test.sh mission): (a) a card whose required gate is met=unsure with evidence is accepted and the result is marked 'not fully checked' with the reason; "
           "(b) a met=no gate still blocks; (c) a claimed action missing from the record still fails (k62m's receipt check is not weakened); (d) an unsure gate is not reworked or blocked by card_loop on its own.",
           "FIX (step 4), smallest change in owns. If the change is outside owns (card/types.ts, card/report.ts, cards_prompt.ts, step_check.ts, pane or skill code), STOP, build nothing, say in result.json which file and why, and do not widen owns. "
           "OPEN (build the default, say so): the mark text = 'not fully checked' plus the gate id and the reason, shown in the owner message; an unsure gate with no evidence still counts as not checked and is returned once."],
    test="accept.test.ts and card_loop.test.ts: an unsure runner gate passes marked 'not fully checked' (red on main); a met=no gate still blocks; a claimed action missing from the record still fails",
    out="card/types.ts, card/report.ts, cards_prompt.ts, step_check.ts, steps.ts, step_loop.ts; pane and skill code; install, restart or live Ryzen run; effibit01"),
  # ------------------------------------------------------------------ wave 20 (k62n shipped in v1.3.5 but a text-box-only gate still blocks on Ryzen)
  C(key="k62o", kind="fix", who="t3-claude", pts=3, wave=20, after=["k62n"], item="5", owner=True, go=GO62O,
    title="v1.3.6 k62o: a card whose only unsure gate is a text-box value still blocks on v1.3.5 (diagnose first)",
    owns=[MI + "card/accept.ts", MI + "card/accept.test.ts", MI + "runner/card_loop.ts", MI + "runner/card_loop.test.ts", MI + "runner/card_evidence.test.ts", LEARN],
    accept=ACC("mission"),
    steps=["Why (real Ryzen runs on v1.3.5, installed 20 Dec 00:22, k62m merged 2d196f99, k62n merged f7aeb5a2). ~/.cache/mission-cards-ryzen/20261220T011409-cards (DeepSeek v4.1 flash, 01:14-01:17) and "
           "20261220T091202-cards (DeepSeek, 09:12-09:15) both stop with 'Card 1 not done: G1 ok (report gives minutes, kilometres, route_summary), G2 ? The page shows the reported result "
           "(the page does not show origin=Marina Bay Sands, mode=driving outside a text box, so this result cannot ...)' then 'blocked: gate_unmet'. The route itself was read correctly (18 min, 8.1 km via Keppel Road). "
           "k62n was built so that an unsure gate passes as 'not fully checked' and only a proven mismatch blocks, yet the run still blocked. The orchestrator did NOT read the full G2 text. "
           "Code: find the exact files with trail. " + TR("trail ask 'accept a card report required gate met'", "trail callers gateMiss", "trail skeleton aux/packages/mission/src/card/accept.ts", "trail skeleton aux/packages/mission/src/runner/card_loop.ts"),
           "REPRODUCE (step 1, diagnose first): from those two run directories (mission.json, chat.txt) read the FULL G2 text and the gate's met value and evidence, then follow the card_loop.ts and accept.ts path that produced 'blocked: gate_unmet'. Quote each verdict and the line of code that returned it.",
           "VERIFIED vs GUESS (step 2), line by line in the handoff. One possibility, UNPROVEN: this gate is a required judge or owner-type gate, or has met=no with the evidence 'cannot confirm', or the runner marks it met=unsure but an accept.ts or card_loop.ts rework path still treats a 'cannot confirm' text-box-only claim as a block. "
           "Another, equally unproven: k62n's unsure path exists but this message goes through a different branch. Say which is true, with the quoted code; do not build until it is shown.",
           "RED TEST (step 3) first, failing on main (quote the run; mission tests only through ryzen-test.sh mission): reproduce the exact block with the real G2 text from the run directory.",
           "FIX (step 4), smallest change in owns. When the ONLY reason a gate is not met is that the value is shown in a text box (or is not visible) and the agent's action record shows the matching action OK, the card passes marked 'not fully checked' with the reason shown to the owner. "
           "Tests that must also pass: (a) a claimed action missing from the record STILL fails (k62m's receipt check is not weakened); (b) a proven mismatch (the page shows a different value) STILL blocks. The lenient path lets no lie through. "
           "If the cause or the change is outside owns (card/types.ts, card/report.ts, cards_prompt.ts, step_check.ts, steps.ts, step_loop.ts, pane or skill code), STOP, build nothing, say in result.json which file and why, and do not widen owns. "
           "OPEN (build the default, say so): the mark text is 'not fully checked' plus the gate id and the reason, as k62n."],
    test="accept.test.ts, card_loop.test.ts and card_evidence.test.ts: the real G2 text from 20261220T011409-cards no longer blocks (red on main); a claimed action missing from the record still fails; a proven mismatch still blocks",
    out="card/types.ts, card/report.ts, cards_prompt.ts, step_check.ts, steps.ts, step_loop.ts; pane and skill code; install, restart or live Ryzen run; effibit01"),

  # ------------------------------------------------------------------ wave 21 (Cheng 20 Dec 'After you sort out the opus issues'; two real Opus faults on Ryzen, diagnose first)
  C(key="k62p", kind="fix", who="t3-claude", pts=3, wave=21, after=["k62n", "cs1a"], item="5", owner=True, go=GO62P,
    title='v1.3.6 k62p: Claude Opus 5.5 [1m] is refused as "extra usage" on Ryzen, the plain model answers (diagnose first)',
    owns=[CB + "claudebridge.go", CB + "claudebridge_test.go", CB + "sse.go", AR + "errors.ts", AR + "errors_e1.test.ts", LEARN],
    accept=ACC(go=True),
    steps=["Why (VERIFIED by the orchestrator on Ryzen, 20 Dec 2026, Kheira v1.3.5: SYSTEM service, sign-in owner@example.com, plan max_5x, claude CLI 2.1.351 at C:\\Users\\winuser\\.local\\bin\\claude.exe). "
           "With agents set to model 'claude-opus-5-5[1m]' every Kheira ask fails with 'Claude says this needs extra usage or a billing change on your plan' (errors.ts claudePlanStop: status 402, or a raw message matching /extra usage/i). "
           "The same account, run as SYSTEM through the claude CLI, answers one word for claude-opus-5-5, claude-opus-5-5[1m] and claude-sonnet-5-5 (all 'ready'). Through Kheira with model 'claude-opus-5-5' (no [1m]) 2 of 2 asks were answered. "
           "It worked with [1m] on v1.3.4 until about 20 Dec 00:40 (+08), then started failing mid-run. The raw upstream status and message are NOT logged anywhere (trellis-aux.log only has the translated sentence), so you must capture them. "
           + TR("trail ask 'claude bridge model 1m context'", "trail skeleton core/internal/claudebridge/claudebridge.go", "trail callers claudePlanStop", "trail skeleton aux/packages/agent-runtime/src/errors.ts"),
           "REPRODUCE (step 1) with the real claude CLI 2.1.351 on Ryzen and a local capture server, the method k62k and k62l used (ryzen-test.sh; never install or restart Kheira). Send the one-word ask for the [1m] model and for the plain model, with the headers and betas the bridge forwards "
           "(the context-1m beta, the full anthropic-beta list) and then without them, and find WHICH part makes Claude demand extra usage. Quote the request the CLI sends, the upstream status and the raw error text. If you cannot reproduce it, say so and stop.",
           "VERIFIED vs GUESS (step 2), line by line in the handoff. The evidence above is verified; the cause is NOT. Candidates, all unproven: the bridge or the CLI adds the 1M-context beta for a [1m] model and this plan is charged extra for it; "
           "the [1m] suffix is passed on wrongly; Claude changed the rule for max_5x about 20 Dec 00:40. Say which one the capture shows, with the quoted header or body.",
           "RED TEST (step 3) first, failing on main (quote the run; Go tests only through ryzen-test.sh go; TypeScript tests through ryzen-test.sh agent-runtime): the real request or error you captured, as a Go test in claudebridge_test.go for the bridge side and an errors_e1.test.ts case for the message side.",
           "FIX (step 4), smallest change within owns, either do not send what triggers the 1M-context charge, or map the [1m] model correctly; AND log the raw upstream status and message (no token, no secret, cut to a sane length) "
           "so the next occurrence can be diagnosed from trellis-aux.log. Keep the owner sentence honest: when the cause is that the 1M-context variant needs extra usage on this plan, say exactly that ('the 1M-context variant needs extra usage on this plan'), not a generic billing change. "
           "Keep every existing bridge and errors test green. If the cause is outside owns (the vendored pi-ai library, models.toml or agent toml on Ryzen, the egress profile, the claude CLI itself), STOP, build nothing, say in result.json which file and why, and do not widen owns. "
           "OPEN (build the default, say so): which side fixes it: default = the bridge stops asking for the 1M context when the plan cannot use it, and the owner sentence names the 1M variant."],
    test="claudebridge_test.go and errors_e1.test.ts: the captured [1m] request no longer triggers the extra-usage refusal (red on main), the raw upstream status and message are logged without secrets, the owner sentence names the 1M-context variant when that is the cause",
    out="the vendored pi-ai library; models.toml and agent toml on Ryzen; the egress profile; the claude CLI; any install or restart of Kheira on Ryzen; effibit01"),
  C(key="k62q", kind="fix", who="t3-claude", pts=3, wave=21, after=["k62n"], item="5", owner=True, go=GO62P,
    title="v1.3.6 k62q: Opus reads the page many times in one reply, the repeats are refused and it gives up (diagnose first)",
    owns=[AR + "turn_stop.ts", AR + "turn_stop.test.ts", AR + "r181_wall_hang.test.ts", AR + "page_history.ts", AT + "pane.ts", LEARN],
    accept=ACC("agent-runtime", "tools"),
    steps=["Why (real Ryzen run, v1.3.5, Claude Opus 5.5 plain model, Kheira's canvas OSIRIS regression, ~/.cache/osiris-ryzen/20261220T001559Z/m2.jsonl, 20 Dec 00:40-00:43 UTC). "
           "The agent sent many identical 'read the page' (pane_snapshot) calls inside ONE reply. turn_stop.ts:171 (duplicateCallReason) answered all repeats with 'Not run: the same pane_snapshot call with the same arguments is already in this reply (call <id>); use its result.' "
           "and the agent then told the owner 'I could not read the page three times; nothing changed on the page' after 57 steps, never finishing the route. The same request passed on DeepSeek v4.1 flash at the same build (18 min, 8.1 km via Keppel Road). "
           + TR("trail ask 'duplicate tool call same reply not run'", "trail callers sameCallEarlier", "trail callers duplicateCallReason", "trail skeleton aux/packages/agent-runtime/src/turn_stop.ts"),
           "REPRODUCE (step 1) from m2.jsonl and the guard code (turn_stop.ts sameCallEarlier, the block near line 392, loop.ts where the result goes back): list each pane_snapshot call of the reply, its id, whether the FIRST call's result was delivered to the model in the same turn, and what the model saw for each repeat. Tests only through ryzen-test.sh agent-runtime.",
           "VERIFIED vs GUESS (step 2), line by line in the handoff. UNPROVEN: whether the first call's result reaches the model in the same turn, so that 'use its result' is true, or the model never sees it (parallel calls in one reply run together, so the first result may come back only with the repeats). Say which is true, with the quoted lines.",
           "RED TEST (step 3) first, failing on main (quote the run): a reply with the same pane_snapshot call three times gives the model the same result text for each, not a 'Not run' failure; and a real runaway loop (the same call over and over across replies) still stops with the repeat message (r181_wall_hang.test.ts keeps its coverage).",
           "FIX (step 4), smallest change within owns, a repeated identical read inside one reply returns the SAME result text as the first call (or is collapsed so the model never sees a failure for a harmless repeat); a side-effect tool is never answered this way; the runaway-loop stop across replies stays. "
           "Show one real run or a replay of m2.jsonl through the new code. If the cause or change is outside owns (loop.ts, the model call code, pane driver or skill code), STOP, build nothing, say in result.json which file and why, and do not widen owns. "
           "OPEN (build the default, say so): the repeat gets the first call's result text word for word; the stop on a real loop is unchanged."],
    test="turn_stop.test.ts and r181_wall_hang.test.ts: three identical pane_snapshot calls in one reply all return the first call's result (red on main); the same call across replies still stops the turn",
    out="loop.ts and the model call code; pane driver, pane skill and mission code; the claude bridge; any install, restart or live Ryzen run; effibit01"),

  # ------------------------------------------------------------------ wave 22 (k62o shipped in v1.3.6 but a text-box quote in the page-read format still blocks on Ryzen)
  C(key="k62r", kind="fix", who="t3-claude", pts=3, wave=22, after=["k62o"], item="5", owner=True, go=GO62R,
    title='v1.3.7 k62r: a card gate quotes a text-box value as "(value ...)" and is refused as not on the page (diagnose first)',
    owns=[MI + "card/accept.ts", MI + "card/accept.test.ts", MI + "runner/card_loop.ts", MI + "runner/card_loop.test.ts", MI + "runner/card_evidence.test.ts", LEARN],
    accept=ACC("mission"),
    steps=["Why (VERIFIED, real Ryzen run on v1.3.6, full test, 20 Dec 12:14-12:17, ~/.cache/mission-cards-ryzen/20261220T121428-cards, summary.txt and mission.json block.text). Cards-style mission 'route Marina Bay Sands to Sentosa in OSIRIS' blocks at card 1: "
           "'Card 1 not done: G1 ok The report gives minutes, kilometres, G2 FAIL The page shows the reported result (not on the page as you quoted it: \"Choose a start (value \"Marina Bay Sands\")\"; not on the page as you quoted it: \"Choose a destination (val...)'. "
           "So v1.3.6 (k62o merged 054c08ed) still blocks: the agent quoted a text-box value in the page-read format and the gate counts the quote as missing from the page (a proven miss) instead of reading a text-box value as seen. "
           "The same mission passes in steps style (292s) on the same build. Earlier v1.3.5 failures: 20261220T091202-cards, 20261219T205330-cards. "
           "Cheng's rule: verify the outcome by what the agent saw; catch a claimed action that did not happen, never refuse what the page shows. "
           "Code: find the exact files with trail. " + TR("trail ask 'card gate quoted text box value not on the page'", "trail callers quotedBox", "trail skeleton aux/packages/mission/src/runner/card_loop.ts"),
           "REPRODUCE (step 1, diagnose first): read the FULL G2 text (mission.json block.text and chat.txt in that run directory) and the gate's evidence, then replay it through checkMatch in card_loop.ts, acceptCard in accept.ts and the card_loop tests. "
           "Quote the agent's quotes, the page read, each verdict and the line of code that returned it.",
           "VERIFIED vs GUESS (step 2), line by line in the handoff; read the code, do not guess. Orchestrator's reading, UNPROVEN until replayed: quotedBox (card_loop.ts ~L197) matches only a quote that starts with the role word "
           "(textbox, searchbox or combobox, then the name, then (value \"...\")); the agent's quote has no role word, so quotedBox is undefined, confirmedText searches outsideBoxes(page.lines) (boxes left out by design), "
           "the quote lands in `not` (~L262) and the gate is met=no. Say why k62o did not cover this and whether the page read holds that textbox. If it is something else, say what, with the quoted code.",
           "RED TESTS (step 3) first, failing on main (quote the run; mission tests only through ryzen-test.sh mission): (a) the exact quote 'Choose a start (value \"Marina Bay Sands\")' against a page read with that textbox: not met=no; "
           "(b) the same with the role word and ref kept (k62m C); (c) the bare value 'Marina Bay Sands' when the page holds it only as a text-box value.",
           "FIX (step 4), smallest change in owns. A quote whose content is on the fresh page read as a text-box value (name and value, with or without the '(value ...)' wrapper and the role word) counts as seen. Tests that must also pass: "
           "(d) a quote naming text absent from the page, or a text box holding a different value, STILL fails (met=no); (e) a claimed action (typed, clicked, picked) with no matching OK action in the record STILL fails (k62m's receipt check is not weakened); "
           "(f) the k62j clock and counter rule is unchanged; a box holds what somebody typed, so a result number still needs a quoted line outside the boxes. "
           "If the cause or the change is outside owns (card/types.ts, card/report.ts, cards_prompt.ts, step_check.ts, steps.ts, step_loop.ts, pane or skill code), STOP, build nothing, say in result.json which file and why, and do not widen owns. "
           "OPEN (build the default, say so): match by name and value from the quote, loosely (case, spacing); both must match one textbox line."],
    test="card_loop.test.ts, card_evidence.test.ts and accept.test.ts: the real quote 'Choose a start (value \"Marina Bay Sands\")' against a page with that textbox counts as seen (red on main); a quote of text absent from the page still fails; a claimed action missing from the record still fails",
    out="card/types.ts, card/report.ts, cards_prompt.ts, step_check.ts, steps.ts, step_loop.ts; pane and skill code; install, restart or live Ryzen run; effibit01"),
]


def tier(c):
    # OWNER-LOCKED (Cheng 10, 13 and 18 Dec 2026; do not change without his permission): tier decides the lane and the model.
    # complex (>=5 pts or tier= set) -> t3-claude Opus 5.5, 60-minute cap; normal (3-4 pts) -> 70% t3-claude Sonnet 5.5,
    # 30% t3-agy Gemini 4 Hydrogen; simple (<=2 pts) -> t3-agy Gemini 4 Hydrogen. A card may set tier= explicitly.
    return c.get("tier") or ("complex" if c["pts"] >= 5 else "normal" if c["pts"] >= 3 else "simple")


# Cards not yet created get their lane from the owner's rule; cards already built keep the lane they ran in.
PENDING = {"bk1b", "bk1c", "bk1d", "k62e", "k62f", "k62g", "k62h", "k62i", "k62j", "k62k", "k62l", "k62m", "k62n", "k62o", "k62p", "k62q", "k62r"}


def lanes():
    i = 0
    for c in sorted(CARDS, key=lambda c: (c["wave"], c["key"])):
        if c["key"] not in PENDING or c["who"] not in FACTORY:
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
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged/done first; build on main as it is then).\n\n"
             if c["after"] else "")
    extra = (DIAG if c["kind"] == "diagnosis" else DESIGNRULE if c["kind"] == "design" else "") + (LIVE if c["live"] else "")
    review = ("Reviewers: chiefengineer and reach (never the author)." if c["who"] != "chiefengineer" else
              "Reviewer: reach (the author is chiefengineer).")
    go = OWNER_GO + c["go"] + "\n\n" if c["go"] else ""
    return ("\n".join(head) + "\n\n" + BRIEF + "\n\n" + c["title"] + "\n\n" + go + after + RULES + extra + "\n\nSteps, in order:\n" +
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
        assert c["kind"] in ("fix", "removal", "diagnosis", "design", "build"), k
        # OWNER-LOCKED (Cheng 18 Dec 2026): all work goes to the Software Factory (t3-claude / t3-agy). Only design docs may go to
        # chiefengineer; ui16 is the one historical dev2 card (built outside the factory by mistake, now under independent review).
        assert c["who"] in FACTORY or (c["who"] == "chiefengineer" and c["kind"] == "design") or k == "ui16", (k, "all work goes to the factory")
        assert c["kind"] != "design" or c["who"] == "chiefengineer", (k, "designs are chiefengineer's")
        assert c["pts"] <= 5, (k, "split anything over 5 pts")
        assert all(a in by for a in c["after"]), k
        assert all(by[a]["wave"] < c["wave"] for a in c["after"]), (k, "after must be an earlier wave")
        assert len(c["title"]) <= 118 and c["title"].startswith(("v1.3.2 ", "v1.3.3 ", "v1.3.5 ", "v1.3.6 ", "v1.3.7 ")), (k, len(c["title"]))
        assert c["accept"].endswith("&& echo accept-ok") and "effibit" not in c["accept"], k
        assert LEARN in c["owns"], k
        assert c["kind"] != "build" or c["hold"] or c["go"], (k, "a build card is held or carries the owner's go")
        assert not c["owner"] or c["hold"] or c["kind"] == "design" or c["go"], (k, "owner decisions: held, design or go")
        if c["kind"] in ("diagnosis", "design"):
            prod = [o for o in c["owns"] if o != LEARN and not o.startswith(D) and not o.endswith(".test.ts")]
            assert not prod, (k, "diagnosis/design owns no product file", prod)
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
    # at most 3 factory cards per wave (Cheng 18 Dec); chiefengineer and dev2 are not factory jobs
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
    rows = ["# v1.3.2 held cards: written in scripts/v132_cards.py, NOT created until the condition is met.",
            "# Release one with: python3 scripts/v132_cards.py --create --wave=N --release=<key> (orchestrator, after the condition).",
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
        print("| Key | Type | Wave | Builder | Tier | After | Live | Owner decision | Title |\n|---|---|---|---|---|---|---|---|---|")
        for c in rows:
            t = c["title"].replace("v1.3.2 ", "").replace("|", "/")
            own = "yes" if c["owner"] else ("held: proof" if c["hold"] else "no")
            print(f"| {c['key']} | {c['kind']} | {c['wave']} | {c['who']} | {tier(c)} | {', '.join(c['after']) or '-'} | "
                  f"{'yes' if c['live'] else '-'} | {own} | {t.split(': ', 1)[-1]} |")
        return
    print(f"{'wave':<4} {'key':<5} {'kind':<9} {'who':<13} {'pts':>3} {'owns':>4} {'body':>5} {'after':<10} {'hold':<4} title")
    for c in rows:
        print(f"{c['wave']:<4} {c['key']:<5} {c['kind']:<9} {c['who']:<13} {c['pts']:>3} {c['_parsed'][0]:>4} {c['_parsed'][1]:>5} "
              f"{','.join(c['after']) or '-':<10} {'HELD' if c['hold'] else '-':<4} {c['title'][7:]}")
    print()
    for w in sorted({c["wave"] for c in rows}):
        ws = [c for c in rows if c["wave"] == w]
        fac = [c["key"] for c in ws if c["who"] in FACTORY]
        print(f"wave {w}: factory {len(fac)} ({', '.join(fac)}), other {', '.join(c['key'] + '/' + c['who'] for c in ws if c['who'] not in FACTORY) or '-'}")
    held = [c["key"] for c in rows if c["hold"]]
    print(f"total: {len(rows)} cards, {sum(c['pts'] for c in rows)} pts; held {len(held)} ({', '.join(held)}); "
          f"live lane {' -> '.join(c['key'] for c in sorted([c for c in rows if c['live']], key=lambda c: c['wave']))}")
    for w_ in warn:
        print("note:", w_)
    print(f"{len(rows)} cards; every body parsed by fctl run_card (owns, accept, repo); no file owned twice in one wave; shared "
          "files chained by after; at most 3 factory cards per wave; live cards chained one at a time - dry run only, nothing created")


if __name__ == "__main__":
    main()
