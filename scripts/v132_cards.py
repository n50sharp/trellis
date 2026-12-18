"""Kheira v1.3.2 cards: fixes with proof, diagnoses first, designs held for the owner.

Cheng 17-18 Dec (verbatim): "Can start v1.3.2 build in parallel. Once the tests are completed, add into the build v1.3.2. Install
only when i say so. I will be resting so based on your judgement do what you can. Important decisions leave it to the morning when
i am up." and "Use software factory and chiefengineer and reach as reviewer. No more than 3 jobs in the sw factory at a time."
Design (one D-section per card, proven vs guess): docs/v1.3.2/v132-design.md. Plan card t_d413f36d, written by ChiefEngineer.

Kinds: fix (cause proven: live run + code), removal (owner order, JEV), diagnosis (reproduce on Ryzen, write findings, NO product
change), design (options + recommendation; written by chiefengineer, reviewed by Reach), build (written now, HELD until the owner's
yes or a diagnosis proves the cause; listed in docs/v1.3.2/hold-create.txt).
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
AN, AR, MI, MS = f"{P}/aux-node/src/", f"{P}/agent-runtime/src/", f"{P}/mission/src/", f"{P}/mission/static/"
SDK, MEM = f"{P}/aux-sdk/src/", f"{P}/memory/src/"
LEARN = ".trail/learnings/**"
D = "docs/v1.3.2/"
DESIGN = D + "v132-design.md"
F = "/home/ngom/.local/bin/kheira-accept"
GO = "bash /home/ngom/trellis-demo/ryzen-test.sh . go"
FACTORY = ("t3-claude", "t3-agy")
SUBSCRIBE = ["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
             "--chat-id=-1003940830491", "--thread-id", "27249", "--user-id", "510041509", "--chat-type", "group",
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


def C(**c):
    c.setdefault("after", [])
    c.setdefault("hold", None)
    c.setdefault("live", False)
    c.setdefault("owner", False)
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
 # ------------------------------------------------------------------ held builds (waves 6-7): owner's yes or diagnosis proof first
 C(key="ui16", kind="build", who="dev2", pts=2, wave=6, after=["f16"], item="16", owner=True,
   hold="owner: show a plan_style switch on the setup page at all, its default (steps or cards) and its words; dev2 look",
   title="v1.3.2 ui16: setup page switch 'Plan as steps / as task cards' sent with the mission (look by dev2)",
   owns=[MS + "mission-setup.mjs", MS + "mission-setup.html", MS + "mission-setup.css", MS + "mission-setup.test.mjs", LEARN],
   accept=ACC("mission"),
   steps=["Why, item 16: f16 made the route keep plan_style; the owner has no way to pick it. Build only after Cheng says yes.",
          "One switch in the setup form, default as Cheng picks, sent as fields.plan_style on create and update, read back from the "
          "mission record. Page kit tokens only; dev2 decides the look. Test first in mission-setup.test.mjs (fails on main)."],
   test="mission-setup.test.mjs: the switch posts plan_style and shows the stored value", out="the planner and the route."),
 C(key="oa1", kind="build", who="t3-agy", pts=2, wave=6, after=["oa0"], item="14",
   hold="diagnosis: create only if oa0 proves the line (cause) with a test that fails on main",
   title="v1.3.2 oa1: 'open app' typed in Agent Chat opens the Open app panel (wired as designed)",
   owns=[MS + "chat-cards.mjs", MS + "chat-cards.test.mjs", MS + "operate.mjs", MS + "operate.test.mjs", LEARN],
   accept=ACC("mission"),
   steps=["Why, item 14; cause and test from " + D + "oa0-open-app-chat.md (this card is created only when that file proves it).",
          "Wire the line oa0 names so a bare 'open app' opens the panel; a line that names an app or address keeps today's "
          "behaviour (pin it first). Test first, failing on main as oa0 wrote it."],
   test="the oa0 test: bare 'open app' opens the panel; named app unchanged", out="the panel's look."),
 C(key="mr1", kind="build", who="t3-claude", pts=4, wave=6, after=["mr0"], item="17", owner=True,
   hold="owner: v1.3.2 builds for items 17/18 are held for Cheng's morning yes; mr0 must have proven the cause",
   title="v1.3.2 mr1: a model change in Welcome reaches chat, worker and planner without a restart; Welcome and files agree",
   owns=[AN + "wire_services.ts", AN + "wire_services.test.ts", AN + "model_reload.test.ts", MI + "welcome/welcome.ts",
         MI + "welcome/welcome.test.ts", LEARN],
   accept=ACC("aux-node", "mission"),
   steps=["Why, item 17; cause from " + D + "mr0-model-reload.md ('## Cards' owns win; the orchestrator syncs before create).",
          "Unskip mr0's tests (they fail on main), then fix the cause mr0 proved: the worker/planner pick up the saved model on "
          "their next turn; Welcome reads back what the files hold. If an agent is not signed in for its provider, Welcome says "
          "which agent, in plain words."],
   test="model_reload.test.ts unskipped: red on main, green after", out="the Claude sign-in flow (cs1)."),
 C(key="cz1", kind="build", who="t3-claude", pts=5, wave=6, after=["cz0", "sc0"], item="19", owner=True, tier="complex",
   hold="owner: Cheng's yes on the cz0 design (task-level card + evidence done check)",
   title="v1.3.2 cz1: task-level mission card and evidence done check (no page-word gate, bookkeeping in code)",
   owns=[MI + "card/render.ts", MI + "card/validate.ts", MI + "card/accept.ts", MI + "card/types.ts", MI + "card/card.test.ts",
         MI + "card/accept.test.ts", MI + "plan/cards_prompt.ts", MI + "plan/cards_prompt.test.ts", LEARN],
   accept=ACC("mission"),
   steps=["Why, item 19; the build is " + D + "cz0-task-level-card.md exactly (its numbers decide; no speed promise).",
          "Render the short card; validateCard accepts a card with no page gates; done = evidence lines + every report field "
          "present; planner prompt shrinks as cz0 says; stored old cards still load. Tests first, incl. the planted wrong-number "
          "page from cz0."],
   test="render size and content per cz0; old card loads; wrong number is reported, not passed", out="the steps path."),
 C(key="k62b", kind="build", who="t3-claude", pts=3, wave=7, after=["k62a", "k62d"], item="5", owner=True,
   hold="owner: Cheng picks the reply style in k62d",
   title="v1.3.2 k62b: one shared reply-style text in the Overlord and minion personas (as the owner picked)",
   owns=[AN + "agent_profiles.ts", AN + "agent_profiles.test.ts", MI + "assist/prompts.ts", MI + "assist/prompts.test.ts", LEARN],
   accept=ACC("aux-node", "mission"),
   steps=["Why, item 5; evidence " + D + "k62a-reply-compare.md, decision " + D + "k62d-reply-style.md.",
          "One style text, imported by both personas (one copy), plus any minion-only gap k62a listed. Tests first: both personas "
          "contain the same style text; nothing else in the prompts changes."],
   test="both persona texts carry the one style block (fails on main)", out="the chat core."),
 C(key="cs1", kind="build", who="t3-claude", pts=5, wave=7, after=["cs0", "mr1"], item="18", owner=True, tier="complex",
   hold="owner: Cheng picks the sign-in option in cs0",
   title="v1.3.2 cs1: Claude sign-in in Welcome the Hermes way (link, paste code), one login for chat, worker and planner",
   owns=[MI + "welcome/api.ts", MI + "welcome/providers.ts", MI + "welcome/providers.test.ts", MS + "welcome.mjs",
         MS + "welcome.html", MS + "welcome.test.mjs", AR + "errors.ts", LEARN],
   accept=ACC("mission", "agent-runtime"),
   steps=["Why, item 18; the build is " + D + "cs0-claude-signin.md as Cheng picked it (owns may change with it).",
          "Tests first: sign in once (fake provider), then chat, worker and planner turns all carry the login; expired login says "
          "which agent in plain words. Live proof on Ryzen is the orchestrator's after install."],
   test="one sign-in reaches all three agents (fails on main)", out="other providers."),
 C(key="bk1", kind="build", who="t3-claude", pts=5, wave=7, after=["bk0"], item="9", owner=True, tier="complex",
   hold="owner: Cheng picks the backup option in bk0",
   title="v1.3.2 bk1: every minion backs up like the Overlord; the Overlord shows each machine's last backup",
   owns=["core/internal/backup/backup.go", "core/internal/backup/backup_test.go", "core/cmd/trellisd/backup.go",
         "core/cmd/trellisd/backup_test.go", LEARN],
   accept=ACC(go=True),
   steps=["Why, item 9; the build is " + D + "bk0-backup-all-machines.md as Cheng picked it (owns may change with it).",
          "Tests first: a minion-role node writes and restores its own backup; the status reaches the Overlord."],
   test="minion backup + restore round trip (fails on main)", out="the page (a later UI card)."),
]


def tier(c):
    # Cheng 18 Dec: a task that is complex gets the 60-minute cap (45 hit it five times). Live, diagnosis, removal and fix cards
    # that run the Ryzen suite are complex whatever their points.
    return c.get("tier") or ("complex" if c["pts"] >= 5 or c.get("live") or c.get("kind") in ("diagnosis", "removal", "fix") else "normal" if c["pts"] >= 3 else "simple")


def body_of(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"], "tier: " + tier(c)]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged/done first; build on main as it is then).\n\n"
             if c["after"] else "")
    extra = (DIAG if c["kind"] == "diagnosis" else DESIGNRULE if c["kind"] == "design" else "") + (LIVE if c["live"] else "")
    review = ("Reviewers: chiefengineer and reach (never the author)." if c["who"] != "chiefengineer" else
              "Reviewer: reach (the author is chiefengineer).")
    return ("\n".join(head) + "\n\n" + BRIEF + "\n\n" + c["title"] + "\n\n" + after + RULES + extra + "\n\nSteps, in order:\n" +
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
    by = {c["key"]: c for c in CARDS}
    assert len(by) == len(CARDS), "duplicate key"
    rc = run_card_mod()
    warn = []
    for c in CARDS:
        k = c["key"]
        assert c["kind"] in ("fix", "removal", "diagnosis", "design", "build"), k
        assert c["who"] in FACTORY + ("chiefengineer", "dev2"), k
        assert c["kind"] != "design" or c["who"] == "chiefengineer", (k, "designs are chiefengineer's")
        assert c["pts"] <= 5, (k, "split anything over 5 pts")
        assert all(a in by for a in c["after"]), k
        assert all(by[a]["wave"] < c["wave"] for a in c["after"]), (k, "after must be an earlier wave")
        assert len(c["title"]) <= 118 and c["title"].startswith("v1.3.2 "), (k, len(c["title"]))
        assert c["accept"].endswith("&& echo accept-ok") and "effibit" not in c["accept"], k
        assert LEARN in c["owns"], k
        assert (c["kind"] == "build") == bool(c["hold"]) or c["kind"] != "build", (k, "every build card is held")
        assert not c["owner"] or c["hold"] or c["kind"] == "design", (k, "owner decisions are held or are designs")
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
