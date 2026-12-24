"""Kheira v1.1.2 factory cards: R200 chat speed (F1-F9), R198/R199 minimal design + floating (cards 0, A-G), the D17
Apprentice step check (R197 rest), M10-M12 learning from experience, and the flaky aux-node cron test.
Cheng 11 Dec (verbatim): "Let build". Orchestrator decisions for him: R199 floating = card G (browser Fullscreen API) now;
card H (Windows always-on-top window) is NOT in v1.1.2; the core patch (K3, K4, error classifier) is NOT in v1.1.2.
Designs: docs/ux/v112/r200-chat-speed.md (F cards), docs/ux/v112/r198-spec.md sections 3, 3b, 6 (cards 0, A-G),
research/v1.1-memory-skills/06-v1.1.2-design.md (M10-M12), scripts/v111_cards.py key d17 (D17). Table:
docs/ux/v112/v112-build-plan.md (harness).
Written by ChiefEngineer (card t_a182bd82), DRY RUN by default. Nothing here creates a card unless --create is given.
Usage: python3 scripts/v112_cards.py [--wave=N] [--only=key,key] [--md]     dry run: parse check + table (--md: markdown)
       python3 scripts/v112_cards.py --create --wave=N                       create ONE wave (orchestrator)
No two cards of one wave own the same file (asserted); cards that share a file are chained by `after` across waves, and the
orchestrator creates wave N only after wave N-1 has merged.
"""
import fnmatch, importlib.util, json, os, re, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.join(os.path.dirname(os.path.dirname(HERE)), "trellis")  # the trellis repo
CREATE = "--create" in sys.argv
sys_argv0 = list(sys.argv)
spec = importlib.util.spec_from_file_location("v0111", os.path.join(REPO, "scripts/v0111_cards.py"))
sys.argv = ["x"]; m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
sys.argv = sys_argv0
P = "aux/packages"
LEARN = ".trail/learnings/**"
COMMON = m.COMMON.replace("docs/v0111-plan.md and ", "").replace("The evidence per item is in the owner's", "The owner's")
# Cheng 6 Dec (rule from day one): "Instead of reinventing the codes. I specifically ask that the harness take reference and codes
# from hermes and pi." Same block as v110/v111.
REUSE = ("\n\nREUSE FIRST (owner rule from day one): before writing new code, look for the same thing in Hermes Agent "
         "(/home/ngom/.hermes/hermes-agent: Python, v1.0), in pi (the @earendil-works/pi-* packages under aux/node_modules/@earendil-works/) "
         "and in Kheira itself (trail ask: never add a second copy). Port the design, data shapes and logic instead of inventing a new "
         "one. Every commit carries one trailer line per source, e.g. \\\"Reuse: hermes agent/redact.py mask_secret -> <your file> "
         "(<what>)\\\" or \\\"Reuse: none - <searched> - <why it does not fit>\\\"; a new file over ~100 lines starts with a header "
         "comment naming its source (Hermes is MIT, Mnemosyne MIT: keep the attribution).")
D = "/home/ngom/fleet-workspaces/trellis-harness/"
R200 = D + "docs/ux/v112/r200-chat-speed.md"
R198 = D + "docs/ux/v112/r198-spec.md"
AUDIT = D + "docs/ux/v112/r198-button-audit.md"
MDES = D + "research/v1.1-memory-skills/06-v1.1.2-design.md"
EXC = D + "docs/e2e-effibit01/2026-12-11/explore-causes.md"
V112 = ("\n\nv1.1.2 RULES (every card): your design is named in the steps (if that file is not readable on your machine, the steps "
        "here are complete). The owner's words: grep -n -E '^[|] (R185|R19[0-9]|R200) ' CHANGELOG.md. Nothing slows a reply; "
        "background work runs only in the one background helper per machine (idle only, stops at once, one job at a time). "
        "The ledger stays append-only (ADR-004); node.db changes use the IF NOT EXISTS derived-table pattern, never a "
        "schema_version bump; file writes use aux-sdk atomic_file. Owner changes go through chat. No hidden session (R180); "
        "no cross talk (R194). Test globs: agent-runtime, aux-node, memory, tools, skills and cli run only flat src/*.test.ts; "
        "mission runs src/**/*.test.ts (a static *.test.mjs needs a *.static.test.ts bridge under mission/src). A handler, job "
        "kind, bus method, route, page or static file you add is registered in the live path in a file this card owns; if that "
        "needs a file you do not own, stop and say so in the handoff.")
COMMON = COMMON + REUSE + V112
F = "/home/ngom/.local/bin/kheira-accept"  # Cheng 5 Dec: card checks run on Ryzen (WSL); falls back to the capped Linux box
UI = ("UI CARD. First reviewer: dev2 (Cheng 9 Dec: UI/UX work goes to dev2), Chief Engineer second. Real browser check "
      "(lesson D33): screenshots at 1440x900 with a stub API, attached to your handoff. ")


def ACC(*pkgs, py=None):
    parts = ([F + " " + " ".join(f"--filter @trellis/{p}" for p in pkgs) + " test"] if pkgs else [])
    parts += [f"python3 -I {py}"] if py else []
    return " && ".join(parts) + " && echo accept-ok"


def TR(*qs):
    return "Find the code with Trail (shell): " + "; ".join(qs) + "."


TESTS1ST = "Tests first, each failing before the change. Run the unit tests the way your brief says (Ryzen only)."
MS, UB = f"{P}/mission/static/", f"{P}/mission/src/ui/"
AS, AN, AR, BG = f"{P}/mission/src/assist/", f"{P}/aux-node/src/", f"{P}/agent-runtime/src/", f"{P}/agent-runtime/src/background/"
ME, SK = f"{P}/memory/src/", f"{P}/skills/src/"
EVT = ("Event shape (same in cards c1 and c2): window event kheira:mission-selected {missionId, source: 'picker'|'talk-to'|"
       "'chat-words'|'chip'}; a handler ignores an event it caused (no loop).")
SPEED = ("R200 (owner: 'speed in responding the kheira chat is important'). Design " + R200 + " section 3, card {f}. Prove "
         "the gain with the F1 'assist timing' log line: quote before/after numbers from a stub turn in the handoff. ")
NOTNOW = "Floating card H (Windows always-on-top window) and the core patch (K3, K4, error classifier) are not in v1.1.2."

R205 = D + "research/v1.1-memory-skills/07-r205-one-agent-per-minion.md"
MR = f"{P}/mission/src/runner/"
CARDS = [
 # ------------------------------------------------------------------ wave 1
 dict(key="s1", who="t3-agy", pts=2, wave=1, after=[],
  title="v1.1.2 F1 R200 chat speed: one 'assist timing' line per chat turn in trellis-aux.log",
  owns=[AS + "assist.ts", AS + "assist_timing_r200.test.ts", AN + "wire_turns.ts", AN + "wire_turns_r200.test.ts",
        AR + "loop.ts", AR + "reply_bench.test.ts", AR + "turn_timing_r200.test.ts", LEARN],
  accept=ACC("mission", "aux-node", "agent-runtime"),
  steps=[SPEED.format(f="F1") + "First card of the R200 chain: every later F card measures with this line. " +
         TR("trail skeleton aux/packages/mission/src/assist/assist.ts", "trail ask 'overlordRunTurn agent.list chat.send'",
            "trail ask 'logTurnTiming pre_ms model_ms'"),
         "assist.ts ask()/answer(): time each lookup (inCodeMachine, currentSessionId, codedAnswer, work.open, load/save, context, "
         "missionMachine, mainNode, browserTabs, loadUsage, missionBrief, machines, machinesBlockFor, browserStatus). wire_turns.ts "
         "overlordRunTurn: agent.list ms and chat.send -> first event ms. loop.ts: the existing logTurnTiming numbers (pre_ms, "
         "model_ms, total_ms, recall ms) also go back with the turn result so aux-node logs them (stderr never reaches the aux log).",
         "One info line per turn, msg 'assist timing', fields in ms, no owner text, no secret. No behaviour change.", TESTS1ST],
  test="a stub chat turn writes exactly one 'assist timing' line with every stage named and numbers >= 0; no owner words in it",
  out="any speed change (cards F2-F9)."),
 dict(key="s7", who="t3-agy", pts=2, wave=1, after=[],
  title="v1.1.2 F7 R200 spike: measure 4-5 Nous chat models (first word, done, JSON kept); report only, no switch",
  owns=["scripts/r200_chat_models.py", "scripts/test_r200_chat_models.py", "docs/design/2026-12-11-r200-chat-models.md", LEARN],
  accept=ACC(py="scripts/test_r200_chat_models.py"),
  steps=[SPEED.format(f="F7 (spike only)") + "No model switch in v1.1.2: the owner picks the model from the report.",
         "scripts/r200_chat_models.py (stdlib only): for each model given (default 5 from the Nous model list, incl. "
         "~deepseek/deepseek-flash-latest as the baseline) send the real assist prompt shape (a saved, redacted prompt file, "
         "~6.6k tokens, plus a 15-token one), streaming, 3 runs each; print first-word s, done s, and whether the reply is one "
         "JSON object with say. Key from env NOUS_API_KEY only, never printed, never written.",
         "scripts/test_r200_chat_models.py: a local stub HTTP server (no network) proves the timing and JSON-kept parse.",
         "Run it once with the fleet Nous key and write docs/design/2026-12-11-r200-chat-models.md: a table per model, the "
         "fastest that keeps JSON, and a one-line recommendation for the owner. If no key is available, write the report with "
         "the stub numbers marked NOT MEASURED and say so in the handoff.", TESTS1ST],
  test="against the stub server: first-word and done times are measured, a non-JSON reply is marked 'JSON lost', the key "
       "never appears in output",
  out="changing the chat model (owner decides later); the Welcome page model picker."),
 dict(key="x1", who="t3-agy", pts=2, wave=1, after=[],
  title="v1.1.2 flaky test: cron.test.ts 'handover runs on the shared scheduler' fails once then passes; fix the cause",
  owns=[AN + "cron.test.ts", AN + "cron.ts", AN + "testutil.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: the test 'handover runs on the shared scheduler in startAuxApiServer and are queued for the background agent' "
         "(aux-node/src/cron.test.ts:696) failed once and passed on re-run at the D3, D10, D10b and D14b merges: 'timed out "
         "waiting for Monday day + week handovers finished' at cron.test.ts:751 after ~2.15 s (logs on the factory box: "
         "/tmp/ryzen-test-9c94c70a64-158220.log l.4409, /tmp/ryzen-test-40819222fe-240435.log l.4429). " +
         TR("trail skeleton aux/packages/aux-node/src/cron.ts", "trail ask 'one run only when two jobs for the same agent are due together'",
            "trail callers waitFor"),
         "Reproduce first on Ryzen: run that one test 30 times with the rest of the aux-node suite in parallel (a loop script in "
         "your worktree, not committed). Suspects, check each and quote what you find: (a) the Monday day and week jobs are due "
         "at the same 03:00 and the 'one run per agent when due together' rule defers the week run to a later real-time tick; "
         "(b) the background runtime runs one job at a time and its poll uses real timers, so under load the second job lands "
         "after the 2000 ms waitFor; (c) clock.advanceBy returns before the scheduler has queued both runs.",
         "Fix the cause (e.g. the scheduler queues every job due at one tick before it returns, or the test awaits the scheduler's "
         "tick promise), not only a longer wait. A longer wait alone is allowed only when the cause is proven to be load, and "
         "the commit says so. 30 of 30 runs must pass.", TESTS1ST],
  test="the 30-run loop passes 30/30 under load; a new case: two jobs due at one tick both have runs before advanceBy resolves",
  out="the Go test TestServeAnswersOwnerOnly (core/cmd/trellis-priv) seen failing once at the D3 merge (separate card if it repeats)."),
 dict(key="r0", who="t3-claude", pts=3, wave=1, after=[],
  title="v1.1.2 R198-0 move talk-to.mjs and chat-cards.mjs out of the chat panel (no behaviour change)",
  owns=[MS + "assist-panel.mjs", MS + "talk-to.mjs", MS + "chat-cards.mjs", MS + "r198_split.test.mjs",
        UB + "r198_split.static.test.ts", AN + "minion_pages.ts", AN + "minion_pages.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=[UI + "Why: R198 design " + R198 + " section 3 card 0: later cards each own one file (A chat-cards.mjs, C talk-to.mjs). " +
         TR("trail skeleton aux/packages/mission/static/assist-panel.mjs", "trail ask 'talkTo select Talk to list'",
            "trail ask 'approval line render decideApproval'"),
         "Move, do not change: talk-to.mjs = the Talk-to select, its list (R193) and its events; chat-cards.mjs = every card drawn "
         "in the chat (approval lines of approvals-in-chat, plan cards, step cards), with one render entry point. assist-panel.mjs "
         "imports both.",
         "The minion page loads assist-panel.mjs: add talk-to.mjs and chat-cards.mjs to the static whitelist in "
         "aux-node/src/minion_pages.ts now, or the minion chat 404s; minion_pages.test.ts proves every module the minion page "
         "imports is whitelisted.", "All existing assist-panel*.test.mjs and approvals-in-chat.test.mjs pass untouched.", TESTS1ST],
  test="r198_split.test.mjs: the panel boots with both modules, Talk to lists the same rows, an approval card renders the same "
       "markup; minion_pages serves /talk-to.mjs and /chat-cards.mjs",
  out="any visible change (cards A-G)."),
 dict(key="m10a", who="t3-claude", pts=5, wave=1, after=[],
  title="v1.1.2 M10 strategy lessons: after each task the helper writes up to 2 lessons, from ok and failed tasks",
  owns=[BG + "jobs/lessons.ts", BG + "jobs.ts", AR + "lessons_job.test.ts", ME + "projection.ts", ME + "lesson_jobs.test.ts",
        ME + "sleep_jobs.test.ts", AR + "sleep_job.test.ts", LEARN],
  accept=ACC("agent-runtime", "memory"),
  steps=["Why: plan M10 and design " + MDES + " decisions 1 and 6. " +
         TR("trail skeleton aux/packages/agent-runtime/src/outcome.ts", "trail skeleton aux/packages/agent-runtime/src/background/jobs/sleep.ts",
            "trail ask 'BG_KIND_ORDER DAILY_KINDS projection bg_job'", "trail ask 'save check runner saveCheck'"),
         "New job kind lesson in background/jobs/lessons.ts, registered in jobs.ts JOB_RUNNERS. memory/src/projection.ts queues one "
         "per finished task: a turn_outcome with steps >= 2, or a mission task end; ok AND failed results; never trivial, "
         "background or silent turns (sleep.ts skipReason rule).",
         "The job reads that turn (readTurn in jobs.ts) and makes ONE curation-lane call: at most 2 lessons, one sentence each "
         "(what worked / what to avoid), or none. Each goes through the D2 save check function as type lesson, subject lesson, "
         "kind = the goal fingerprint (aux-sdk/src/fingerprint.ts), with from = the turn's event id. Stops at once on bg.stop.",
         "Reuse: Google ReasoningBank (Apache-2.0) prompt shape; hermes agent/background_review.py do-not-capture block.", TESTS1ST],
  test="a fixture of 6 finished tasks (3 ok, 2 failed, 1 trivial) queues 5 lesson jobs; a stub model gives lessons saved with "
       "from; junk answer = no change; a duplicate lesson merges; the trivial turn is never read",
  out="ranking by use (m10b); the Memory page (mui)."),
 # ------------------------------------------------------------------ wave 2
 dict(key="s2", who="t3-claude", pts=5, wave=2, after=["s1"],
  title="v1.1.2 F2 R200 chat speed: run the lookups before the model call side by side, with limits and short caches",
  owns=[AS + "assist.ts", AS + "assist_parallel_r200.test.ts", AN + "wire_turns.ts", AN + "wire_turns_r200.test.ts",
        AR + "loop.ts", AR + "turn_timing_r200.test.ts", SK + "skills.ts", SK + "index.test.ts", SK + "list_cache_r200.test.ts", LEARN],
  accept=ACC("mission", "aux-node", "agent-runtime", "skills"),
  steps=[SPEED.format(f="F2 (expected 3-5 s)") + TR("trail skeleton aux/packages/mission/src/assist/assist.ts",
            "trail ask 'skills list SkillStore'", "trail ask 'ownerAppSkillsNote'"),
         "assist.ts answer(): run the independent lookups with Promise.all (context, missionMachine + mainNode, browserTabs, "
         "loadUsage, missionBrief, machines, machinesBlock, browserStatus); skip the mission ones when no mission is selected; each "
         "has a 500 ms limit and a slow one is left out of the prompt like a failed one today. wire_turns.ts: cache agent.list, "
         "browserStatus and machines for 10 s.",
         "Agent side: skills/src/skills.ts SkillStore.list() cached until the skills folder changes (mtime of the folder and "
         "each SKILL.md); loop.ts ownerAppSkillsNote with a 300 ms limit.", TESTS1ST],
  test="with stub lookups of 400 ms each the pre-model stage is under 600 ms, not the sum; a 2 s lookup is left out and the "
       "turn goes on; skills.list reads disk once until a SKILL.md changes",
  out="memory recall (F3); streaming (F5)."),
 dict(key="a1", who="t3-claude", pts=5, wave=2, after=["r0"],
  title="v1.1.2 R198-A1 chat words for destructive actions: fixed grammar, confirm card, works with the model down",
  owns=[AS + "chat_actions.ts", AS + "chat_actions.test.ts", AS + "api.ts", AS + "api.test.ts", AN + "agent_chat_route.ts",
        AN + "agent_chat_route.test.ts", AN + "agent_chat_approvals.test.ts", MS + "chat-cards.mjs", MS + "chat_cards_r198.test.mjs",
        UB + "chat_cards_r198.static.test.ts", "docs/design/2026-12-11-r198-chat-words.md", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=[UI + "Why: R198 " + R198 + " sections 0 and 3 card A. Section 0 blocker RESOLVED: agent_chat_route.ts holds no "
         "intents (it only carries agent_turn to a minion); chat words live in mission/src/assist/commands.ts and mission_words.ts. " +
         TR("trail skeleton aux/packages/mission/src/assist/commands.ts", "trail ask 'POST assist route api.ts'"),
         "Inventory first: for each 'MOVE INTO CHAT' row of " + AUDIT + " write in docs/design/2026-12-11-r198-chat-words.md "
         "the words, works today yes/no, test file. Card b1 removes a button only when its row says yes with a test.",
         "New chat_actions.ts, a fixed grammar (rules, no model): archive, clean up, delete, delete archived, restore mission, "
         "restart agents, remove machine. A match returns a confirm card naming the exact target and run count, acting only on "
         "the red button click (typed yes is not enough); a misread sentence never acts. Hook it in api.ts POST /assist before "
         "the model and in agent_chat_route.ts for the minion chat. Stop is not a confirm.",
         "chat-cards.mjs renders the card. Approve / Deny work with the model stubbed down. No cross talk (R194).", TESTS1ST],
  test="one case per destructive sentence; 'delete changi' shows the card with the target and run count and acts only on the "
       "click; 'yes' typed does nothing; Approve works with the model down",
  out="the other chat words (a2); removing buttons (b1)."),
 dict(key="m10b", who="t3-agy", pts=3, wave=2, after=["m10a"],
  title="v1.1.2 M10 lessons ranked by use: helped / hurt counts, recall order, 'what did you learn this week'",
  owns=[ME + "db.ts", ME + "projection.ts", ME + "recall.ts", ME + "lesson_use.test.ts", ME + "evalset/cases-m10.json",
        ME + "sleep_jobs.test.ts", f"{P}/tools/src/memory_manage.ts", f"{P}/tools/src/memory_manage_m10.test.ts", LEARN],
  accept=ACC("memory", "tools"),
  steps=["Why: M10 'ranked by whether it helped later', design " + MDES + " decision 2. " +
         TR("trail ask 'recall_ids turn_outcome outcomes table'", "trail skeleton aux/packages/memory/src/recall.ts"),
         "Derived table lesson_use(item_id, used, helped, hurt, last_used), IF NOT EXISTS, filled in projection.ts from "
         "turn_outcome.recall_ids for lesson items: used +1; helped when the turn is ok and the owner did not correct; hurt "
         "when failed or corrected (owner_signal). Rebuildable from the ledger.",
         "recall.ts orders lessons by helped - hurt; hurt >= 2 with helped 0 falls under the D4 floor (kept, not deleted).",
         "memory_manage action lessons {days}: the lessons with counts; 'forget that lesson' uses the existing forget path. "
         "Add evalset/cases-m10.json (4 cases); print MEMEVAL m10_ok=<n>/<n>.", TESTS1ST],
  test="three turns recalling a lesson (2 ok, 1 failed) give used 3 helped 2 hurt 1; a projection rebuild gives the same row; "
       "a hurt-only lesson is not recalled; lessons action lists the week",
  out="the Memory page (mui)."),
 # ------------------------------------------------------------------ wave 3
 dict(key="s3", who="t3-claude", pts=3, wave=3, after=["s2"],
  title="v1.1.2 F3 R200 chat speed: memory lookup on the owner's own words, with an 800 ms limit",
  owns=[AS + "assist.ts", AS + "assist_recall_r200.test.ts", AN + "wire_turns.ts", AN + "wire_turns_r200.test.ts", AR + "loop.ts",
        AR + "recall_query.ts", AR + "helpers.test.ts", AR + "recall_text_r200.test.ts", LEARN],
  accept=ACC("mission", "aux-node", "agent-runtime"),
  steps=[SPEED.format(f="F3 (0-7 s; 7 s seen on a first message)") + TR("trail ask 'isTrivialPrompt memory.recall loop'",
            "trail skeleton aux/packages/agent-runtime/src/recall_query.ts"),
         "chat.send carries the owner's own text as recall_text (assist.ts -> wire_turns.ts); loop.ts uses it for recall and for "
         "isTrivialPrompt, not the wrapped prompt (~5k chars of rules today, so 'OK' never skipped recall). Missing recall_text = "
         "today's behaviour.",
         "recall gets an 800 ms limit and runs while the user_msg ledger write runs; a slow recall is skipped with the existing "
         "'memory.recall unavailable' guard line.", TESTS1ST],
  test="'OK' with a 5k wrapped prompt skips recall; a 2 s stub recall is cut at 800 ms and the turn goes on; recall uses the "
       "owner's words only",
  out="warming the session (F4)."),
 dict(key="a2", who="t3-claude", pts=5, wave=3, after=["a1"],
  title="v1.1.2 R198-A2 chat words for everything else the buttons did (app, learn, memory, plan, terminal, full screen)",
  owns=[AS + "chat_actions.ts", AS + "chat_actions_a2.test.ts", MS + "chat-cards.mjs", MS + "chat_cards_r198.test.mjs",
        UB + "chat_cards_r198.static.test.ts", "docs/design/2026-12-11-r198-chat-words.md",
        f"{P}/aux-node/src/wire_ui_overlord.ts", f"{P}/aux-node/src/wire_chat_actions.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=[UI + "Why: R198 " + R198 + " section 3 card A (second half); the inventory a1 wrote lists what is missing. " +
         TR("trail ask 'chat_actions grammar confirm card'", "trail skeleton aux/packages/mission/static/chat-cards.mjs"),
         "Add to the fixed grammar (rules first, the model only for words no rule matches): open / close app; start / stop learn; "
         "memory search; new chat; steps on / off; show plan / audit / findings / rules; per-minion mode (toward fewer checks "
         "it returns the mode question as a card); terminal command / filter / machine; clear finished / show older tasks; full "
         "screen on / off and more / less see-through (R199). A page action is returned as {page_action, args} and run by one "
         "dispatcher in chat-cards.mjs.",
         "FIRST, wire a1 into the live path (a1 handoff W1): call setChatActionHost(...) from aux-node/src/wire_ui_overlord.ts with the real mission list (run counts), archive/unarchive/delete/cleanup/deleteArchived from the mission service and restart via /ops/restart; until then a1's words only answer that the menu still does it. One test in wire_chat_actions.test.ts through the real wiring (a delete word -> confirm card -> /mission/api/assist/action deletes through the service).",
         "Update the inventory table: every row yes with its test. Restart agents stays in Settings too.", TESTS1ST],
  test="one case per sentence of the audit's MOVE INTO CHAT rows; each returns the right page_action or server action; an "
       "unknown sentence goes to the model as today",
  out="removing buttons (b1-f); the floating shell (g)."),
 dict(key="m11a", who="t3-claude", pts=5, wave=3, after=["m10b"],
  title="v1.1.2 M11 workflow skills: two ok runs with the same steps make a candidate skill (T1 gate, made by workflow)",
  owns=[BG + "jobs/workflow.ts", BG + "jobs.ts", AR + "workflow_job.test.ts", ME + "db.ts", ME + "projection.ts",
        ME + "workflow_seen.test.ts", ME + "sleep_jobs.test.ts", AN + "background.ts", AN + "memory_m9.test.ts",
        SK + "usage.ts", SK + "usage.test.ts",
        ME + "bg_jobs.test.ts", AN + "background.test.ts", AN + "background_runtime.test.ts", LEARN],
  accept=ACC("agent-runtime", "memory", "aux-node", "skills"),
  steps=["Why: plan M11, design " + MDES + " decisions 3 and 6. " +
         TR("trail ask 'readTurn tool calls ledger turn_id'", "trail skeleton aux/packages/skills/src/gate.ts",
            "trail ask 'CreatedBy withWriteOrigin'", "trail ask 'SCHEDULED_KINDS DAILY_KINDS'"),
         "Daily kind workflow (after sleep; DAILY_KINDS / BG_KIND_ORDER in projection.ts, SCHEDULED_KINDS in background.ts), "
         "registered in jobs.ts. Input: the day's ok turns and mission tasks with >= 3 tool steps. A step fingerprint (tool "
         "names + normalised key args) goes in derived table workflow_seen(fingerprint, first_turn, ok_runs).",
         "The second ok run of a fingerprint makes ONE curation call writing a draft SKILL.md (Agent Skills format) with "
         "created_by workflow (add it to CreatedBy in skills/src/usage.ts), state candidate, only after runT1Gate passes; "
         "written with withWriteOrigin. Never inside a turn.", TESTS1ST],
  test="two ok runs with the same 4 steps give one candidate skill created_by workflow; one run or a failed run gives none; a "
       "gate failure writes nothing; the sweep stops at once on bg.stop",
  out="keep / retire after use (m11b); sharing (m12)."),
 # ------------------------------------------------------------------ wave 4
 dict(key="s4", who="t3-agy", pts=3, wave=4, after=["s3", "a1"],
  title="v1.1.2 F4 R200 chat speed: warm the chat session when the panel opens and on New chat",
  owns=[AR + "loop.ts", AR + "session_warm_r200.test.ts", AS + "api.ts", AS + "api.test.ts", AS + "assist.ts",
        AS + "assist_warm_r200.test.ts", AN + "api.ts", AN + "api_session_warm_r200.test.ts", "schema/v1/aux-api.json",
        AN + "wire_turns.ts", AN + "wire_turns_r200.test.ts", LEARN],
  accept=ACC("mission", "agent-runtime", "aux-node"),
  steps=[SPEED.format(f="F4 (3-7 s on the first message)") + TR("trail ask 'getOrCreateSession rebuild ledger'",
            "trail ask 'assist GET session history new chat'"),
         "loop.ts: a session.warm call that runs getOrCreateSession (rebuild from the ledger) without a turn. assist.ts / api.ts "
         "call it when the panel loads its history (GET) and on New chat, server side (no page file changes), at most once per "
         "session, in the background; a failure is logged only.",
         "Wiring: loop.ts answers a new agent call session.warm (next to turn.run); aux-node/src/api.ts handles bus method "
         "session.warm and forwards it to the agent (as chat.send -> turn.run), listed in schema/v1/aux-api.json; the mission "
         "side reaches it through the host in aux-node/src/wire_turns.ts (as overlordRunTurn does).", TESTS1ST],
  test="after a GET of the chat history the first message skips the rebuild (timing line shows ~0 ms for it); a warm failure "
       "does not break the chat",
  out="page changes."),
 dict(key="b1", who="t3-claude", pts=5, wave=4, after=["a2"],
  title="v1.1.2 R198-B1 Operation page stripped to minimal; mission list logic kept; Settings menu holds the rest",
  owns=[MS + "operate.html", MS + "operate.mjs", MS + "operate.css", MS + "operate.test.mjs", MS + "operate-no-mission.test.mjs",
        MS + "operate-poll.test.mjs", MS + "operate-stop-running.test.mjs", MS + "r113c-rules-drawer.test.mjs",
        MS + "memory.test.mjs", MS + "memory_v111.test.mjs", MS + "v101_d68_d69.test.mjs", MS + "v103_d75_d78.test.mjs",
        MS + "v104-pageui.test.mjs", MS + "r180-one-canvas.test.mjs", MS + "mission-label.test.mjs", MS + "learn.test.mjs",
        MS + "learn_health.test.mjs", MS + "learn_share.test.mjs", MS + "learn_rx_review_t8abcdbbb.test.mjs",
        MS + "open-app.test.mjs", UB + "operate.static.test.ts", UB + "operate-no-mission.static.test.ts",
        UB + "mission-label.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=[UI + "Why: R198 " + R198 + " sections 1-3 card B, 6. Remove a control only if its row in "
         "docs/design/2026-12-11-r198-chat-words.md says yes with a test, else keep and list it. " +
         TR("trail skeleton aux/packages/mission/static/operate.mjs"),
         "Delete per section 1: archived checkbox, Refresh, the 5 menu items, Missions link, Stop mission strip, Memory, "
         "Watch/Learn, Open app form, card-size slots (drop the import), Terminal card shell, duplicate "
         "mode-seg + Per minion, their dialogs. Keep mission-picker and its list logic. Settings order: e-mail, Owner and AI, "
         "Plan & alerts, Team, Connect my browser, Restart agents, Restart Kheira, Start setup again.",
         "Failed mission: plain New mission, no primary Start, no retry, no raw ids. No-mission state as r198-no-mission.png. "
         "Icon buttons: aria-label + title; names cut at ~280 px + tooltip. Rewrite the listed tests; add bridges for "
         "operate-no-mission and mission-label. Drop the chat Maximize button too (p1 cannot); keep its CSS (r192_width).", TESTS1ST],
  test="each removed id is absent; mission-picker lists open missions; Settings order as above; failed status has no "
       ".btn-primary start; screenshot 1440x900 matches r198-after-operate.png",
  out="header selector, Stop, mode (c1, c2); canvas sources (d); tokens (b2)."),
 dict(key="b2", who="t3-agy", pts=3, wave=4, after=["a2"],
  title="v1.1.2 R198-B2 look: both faint tokens, button contrast pairs, one focus ring, floating tokens",
  owns=[MS + "calm.css", f"{P}/canvas/static/theme/ember.css", f"{P}/canvas/static/theme/ember.test.mjs", MS + "counts.test.mjs",
        f"{P}/mission/src/ops/counts.static.test.ts", LEARN],
  accept=ACC("mission", "canvas"),
  steps=[UI + "Why: R198 " + R198 + " card B (look part), 3b 'Contrast', 6 (5.1-5.5). " +
         TR("trail ask 'text-faint faint ember tokens'"),
         "ember.css: --text-faint and --faint (both #a98a6d today, l.19-20 and l.63-64) to #bfa183, or alias one to the other. "
         "Add --float-bg-idle .78, --float-bg-active .94, --float-w 360px, --float-h 520px, --float-edge 20px (used by card g). "
         "calm.css: one focus ring (2 px amber) for every control.",
         "ember.test.mjs: every text token against the three ember surfaces >= 4.5:1, both faint tokens, and the button pairs "
         "(white on Stop red, white on Approve ember, dark on amber Start). counts.test.mjs keeps its --estop check.", TESTS1ST],
  test="the contrast check fails on #a98a6d and passes after; the five float tokens exist",
  out="markup (b1)."),
 dict(key="d17", who="t3-agy", pts=3, wave=4, after=["a2"],
  title="v1.1.2 D17 R197 Apprentice step check in the chat: step text in an edit box, Approve / Change / Skip / Stop",
  owns=[MS + "chat-cards.mjs", MS + "assist-panel.css", MS + "approvals_r197.test.mjs", UB + "approvals_r197.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=[UI + "Why: R197 'every steps ... need to be check by the user and can be modify before going ahead'. D16 (merged) added "
         "the server side (run_approvals step text and the edit decision). Design: research/v1.1-memory-skills/05-v1.1.1-design.md "
         "D17. Since card r0 the chat's cards live in chat-cards.mjs (a1/a2 own it before you), so the step card goes there, not "
         "in assist-panel.mjs. " + TR("trail ask 'approval line render decideApproval'", "trail skeleton aux/packages/mission/static/chat-cards.mjs"),
         "On the working machine's mission chat, an Apprentice ask shows the step text in an edit box with Approve, Change, Skip "
         "and Stop; Change sends the edited text with the edit decision. Operator shows one line 'Start this run on <machine>?' "
         "with Approve / Stop. Plain words, keyboard reachable, phone width ok. The mode segment (card c2) only shows the mode; "
         "this card reads the mode from the ask. approvals-in-chat.test.mjs (R194) passes with no assertion removed.",
         "Reuse: Kheira approvals-in-chat pattern.", TESTS1ST],
  test="a stub Apprentice ask renders the edit box with the step text; Change posts the edited text; Operator renders one start "
       "line; screenshots at 1440x900 and 390 px",
  out="the gate itself (D16, merged)."),
 dict(key="p1", who="t3-agy", pts=3, wave=4, after=["a2"],
  title="v1.1.2 R198-P chat panel: no Steps, New chat or Maximize buttons; mic inside the message box; Talk as an icon",
  owns=[MS + "assist-panel.mjs", MS + "chat.css", MS + "voice.mjs", MS + "assist-panel.test.mjs", MS + "assist-panel-r124.test.mjs",
        MS + "assist-panel-d101.test.mjs", MS + "assist-panel-r163.test.mjs", MS + "assist-panel-r165.test.mjs", MS + "voice.test.mjs",
        UB + "assist-panel.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=[UI + "Why: R198 " + R198 + " section 1 'Chat panel' (no card letter in section 3; this card closes it). The chat "
         "words for steps on/off and new chat exist since a2. " + TR("trail ask 'assist-verbose-toggle assist-new-chat maximize'"),
         "Remove the Steps toggle, New chat and Maximize buttons; the mic moves inside the message box; the 'Talk' label becomes "
         "an icon with aria-label and title; the New messages jump stays; the hint line under the box lists the sentences "
         "('Say: new mission · open notepad on effibit01 · show the plan · stop'). Styles go in chat.css (assist-panel.css belongs "
         "to d17 then c1).",
         "Rewrite the listed tests for the removed ids; /new still works. The Maximize button is made in operate.mjs and "
         "minion-operate.mjs, not in this panel: card b1 removes it on the overlord and card e on the minion; you remove the "
         "Steps toggle and New chat only.", TESTS1ST],
  test="the three buttons are gone; 'new chat' words and /new still start a fresh chat; the mic is inside the box; screenshot "
       "1440x900 and 390 px",
  out="Talk-to sync (c1); streaming text (s5b)."),
 dict(key="f", who="t3-claude", pts=5, wave=4, after=["a2"],
  title="v1.1.2 R198-F setup pages: Welcome, Mission setup and Team without extra buttons",
  owns=[MS + "welcome.html", MS + "welcome.mjs", MS + "welcome.css", MS + "mission-setup.html", MS + "mission-setup.mjs",
        MS + "mission-setup.css", MS + "team.html", MS + "team.mjs", MS + "team.css", MS + "welcome.test.mjs", MS + "welcome_nous.test.mjs",
        MS + "welcome_r191.test.mjs", MS + "mission-setup.test.mjs", MS + "team.test.mjs", UB + "welcome.static.test.ts",
        UB + "team.static.test.ts", UB + "mission-setup.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=[UI + "Why: R198 " + R198 + " section 1 'Setup pages', card F. " + TR("trail ask 'btn-add mission setup'", "trail skeleton aux/packages/mission/static/team.mjs"),
         "Welcome: drop Refresh list. Mission setup: fold the lists under More details, drop + Add buttons (an empty trailing row, "
         "Enter adds). Team: drop the -/number/+ size controls (grep team.test.mjs fully), long 'Open X's Kheira' buttons become "
         "link icons, fast readings under More details; Add machine stays one button with its one-time copy box. Wizard step nav "
         "only while setup is not complete. Secrets are still saved only by their Save buttons.", TESTS1ST],
  test="no + Add buttons, Enter adds a row; no team-size controls; secrets not saved without Save; screenshots match the three "
       "r198-after-*.png",
  out="the Operation page (b1)."),
 dict(key="m11b", who="t3-agy", pts=3, wave=4, after=["m11a"],
  title="v1.1.2 M11 a workflow skill is kept after 2 ok uses and retired after 2 failed ones",
  owns=[SK + "usage.ts", SK + "usage.test.ts", SK + "health_review.ts", SK + "workflow_keep.test.ts", BG + "jobs/workflow.ts",
        AR + "workflow_job.test.ts", SK + "loader.ts", SK + "loader.test.ts", LEARN],
  accept=ACC("skills", "agent-runtime"),
  steps=["Why: M11 'kept only after 2 successful uses', design " + MDES + " decision 4. " +
         TR("trail ask 'textSkillRuns skill_run'", "trail skeleton aux/packages/skills/src/health_review.ts"),
         "skill_run events count per candidate: 2 ok runs -> kept; 2 failed runs first -> retired through the existing rollback / "
         "owner_change path, only when the skill is not in use, and listed in Changes made in the background. A candidate shows "
         "'(new)' in the skill index.",
         "Wiring: the skill index is skillIndex() in skills/src/loader.ts (offeredToAgents filter): the '(new)' mark goes there, "
         "a candidate must stay offered, and the index bytes stay the same while nothing changes (ADR-005 cached prefix).", TESTS1ST],
  test="2 ok runs keep it; 2 fails retire it while idle and not during a run; a kept skill is never retired by this rule",
  out="sharing (m12)."),
 # ------------------------------------------------------------------ wave 5
 dict(key="s5", who="t3-claude", pts=4, wave=5, after=["s4"],
  title="v1.1.2 F5a R200 stream the reply: the server passes the agent's text pieces to a fast poll route",
  owns=[AN + "wire_turns.ts", AN + "wire_turns_r200.test.ts", AS + "assist.ts", AS + "api.ts", AS + "api.test.ts",
        AS + "assist_stream_r200.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=[SPEED.format(f="F5, server half") + TR("trail ask 'wire_turns onEvent text pieces'", "trail ask 'POST assist answer api.ts'"),
         "wire_turns.ts passes the agent's text pieces (onEvent) to assist.ts; assist.ts keeps the growing 'say' value read out of "
         "the partial JSON (a small tolerant reader). New GET /mission/api/assist/partial?session_id=…&since=… answers the say "
         "text so far (250 ms poll from the page, card s5b). pane_act and take_work turns never expose half steps; Stop ends the "
         "partial at once. The final answer (name prefix, evidence note, Checked line) is unchanged.", TESTS1ST],
  test="a stub agent emitting 5 pieces of {\"say\":\"Hello there\"} gives growing partials; a pane_act turn gives no partial; "
       "Stop ends it",
  out="the page (s5b)."),
 dict(key="c1", who="t3-claude", pts=5, wave=5, after=["b1", "d17"],
  title="v1.1.2 R198-C1 header mission selector and Talk-to sync; needs-you chip opens the waiting mission's chat",
  owns=[MS + "operate.html", MS + "operate.mjs", MS + "talk-to.mjs", MS + "assist-panel.css", MS + "operate.test.mjs",
        MS + "operate-poll.test.mjs", MS + "mission-label.test.mjs", MS + "goal-check.test.mjs", MS + "live-feed.test.mjs",
        MS + "ext-update.test.mjs", MS + "r180-canvas.test.mjs", MS + "assist-panel-r193.test.mjs", MS + "mission-select-sync.test.mjs",
        UB + "operate.static.test.ts", UB + "mission-select-sync.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=[UI + "Why: R198 " + R198 + " section 3b (owner: 'By default selecting the mission will change the chat to the mission "
         "agent') and card C. " + EVT + " " + TR("trail ask 'mission-picker selectedMissionId'", "trail skeleton aux/packages/mission/static/talk-to.mjs"),
         "The mission-picker becomes the header title button (aria-haspopup listbox, chevron, hover, focus ring): rows = open, "
         "not achieved, not deleted missions (R193 query) with a status pill, then Show archived (read-only, never in Talk "
         "to), then + New mission. Keyboard as 3b. One handler sets page and Talk to, per the 3b table.",
         "Sync note under Talk to: green same mission / amber diverged with the inline link 'Back to <mission>'s chat'. The "
         "needs-you chip opens the waiting mission's chat (source chip); Talk to marks waiting missions with a dot and count.",
         "assist-panel-r193.test.mjs: no assertion removed, cases added.", TESTS1ST],
  test="mission-select-sync.test.mjs: one case per 3b table row plus no event loop; screenshots match r198-mission-select-open, "
       "-picked, -diverged and r198-needs-you.png",
  out="Stop and the mode segment (c2)."),
 dict(key="c2", who="t3-agy", pts=4, wave=5, after=["b1"],
  title="v1.1.2 R198-C2 one Stop that acts at once with a Resume banner; mode segment asks only toward fewer checks",
  owns=[MS + "stop.mjs", MS + "stop.css", MS + "stage-bar.mjs", MS + "mode.mjs", MS + "mode.css", MS + "stop.test.mjs",
        MS + "stage-bar.test.mjs", MS + "mode.test.mjs", MS + "operate-stop-running.test.mjs", f"{P}/mission/src/ops/stop.static.test.ts",
        UB + "stage-bar.static.test.ts", f"{P}/mission/src/trust/mode.static.test.ts", UB + "operate-stop-running.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=[UI + "Why: R198 " + R198 + " section 1 'Mode picker', card C, review fixes 2.1 and 1.6. " + EVT + " " +
         TR("trail skeleton aux/packages/mission/static/stop.mjs", "trail ask 'confirmModeChange scope mission'"),
         "Reproduce the duplicate id estop on the live page markup first; then exactly one #estop after boot. Stop acts at once "
         "on the shown mission (from the event above; fleet-wide when none), no scope question; then the stopped banner: Resume "
         "(today's confirm_resume, naming the mission) and 'Stop everything too'; a pending approval is withdrawn and says so.",
         "Mode segment: 3 modes, no Setting-up tab, label 'Mode · this mission' (no mission: 'default for new missions'); "
         "toward fewer checks a small in-place question naming the machine ('Let effibit01 run without asking you?', Cancel "
         "focused, Esc cancels); toward more checks one tap. Per-minion override = chat words (a2).",
         TESTS1ST],
  test="one #estop; Stop stops the shown mission at once and shows Resume + Stop everything too; Supervisor->Apprentice is "
       "one tap, Apprentice->Supervisor asks; screenshots r198-stopped.png and r198-mode-confirm.png",
  out="the header selector (c1); the minion page Stop (e)."),
 dict(key="m12", who="t3-claude", pts=5, wave=5, after=["m11b"],
  title="v1.1.2 M12 fleet sharing: lessons and kept skills flow between machines with source and version, private stays",
  owns=[ME + "propose.ts", ME + "propose.test.ts", BG + "jobs/share.ts", BG + "jobs.ts", AR + "share_job.test.ts",
        ME + "projection.ts", ME + "sleep_jobs.test.ts", AN + "background.ts", AN + "memory_m9.test.ts", AN + "wire_fleetmem.test.ts",
        f"{P}/mission/src/plan/skills_sync.ts", f"{P}/mission/src/plan/skills_sync.test.ts", ME + "bg_jobs.test.ts",
        AN + "background.test.ts", AN + "background_runtime.test.ts", AN + "wire_changes_minion.ts", AN + "wire_changes_minion.test.ts", LEARN],
  accept=ACC("memory", "agent-runtime", "aux-node", "mission"),
  steps=["Why: plan M12, design " + MDES + " decision 5. " +
         TR("trail skeleton aux/packages/memory/src/propose.ts", "trail skeleton aux/packages/mission/src/plan/skills_sync.ts",
            "trail ask 'fleet memory adopt scope fleet'"),
         "Daily kind share (after workflow), registered in jobs.ts and the kind lists. It proposes lessons and kept workflow "
         "skills to the fleet with source machine and version: lessons through memory.propose (scope fleet, from_node, revision), "
         "skills through the R134 share (createSkillSync / adopt.ts, no second path) with source and version.",
         "Privacy check before any fleet write: only lessons and kept workflow skills; aux-sdk redact finds nothing; no subject of "
         "a node-scope owner fact (owner, people, paths, accounts) appears; else it stays node. 'keep this lesson on this "
         "machine' sets scope node.",
         "Wiring: share goes in DAILY_KINDS / BG_KIND_LAST (projection.ts), SCHEDULED_KINDS (aux-node background.ts) and JOB_RUNNERS; "
         "bg_jobs.test.ts (daily kinds list), background.test.ts (seeded kinds count) and background_runtime.test.ts pin them. The "
         "minion has a fleetmem handler for skill only (aux-node wire_changes_minion.ts): register the lesson handler there.", TESTS1ST],
  test="a planted owner fact, a key and a path never leave the machine; a clean lesson reaches the stub fleet with from_node "
       "and revision; a minion adopts it once",
  out="the Memory page (mui)."),
 # ------------------------------------------------------------------ wave 6
 dict(key="s6", who="t3-claude", pts=5, wave=6, after=["s5"],
  title="v1.1.2 F6 R200 smaller chat prompt: fixed rules once in the system prompt, fewer toolsets for plain chat",
  owns=[AS + "assist.ts", AS + "assist.test.ts", AN + "agent_profiles.ts", AN + "agent_profiles.test.ts", AN + "r86_chat_context.test.ts",
        AS + "assist_prompt_r200.test.ts", AN + "wire_ui_overlord.test.ts", AN + "skills_home.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=[SPEED.format(f="F6") + TR("trail ask 'PLAIN_REPLY PANE_HELP HANDOFF_HELP'", "trail skeleton aux/packages/aux-node/src/agent_profiles.ts"),
         "Put PLAIN_REPLY, PANE_HELP and HANDOFF_HELP in the overlord-assist profile's system prompt (agent_profiles.ts writes "
         "auxconf/agents/overlord-assist.toml) as a stable prefix; each turn sends only what changed (page read, tabs, brief). "
         "Drop planning and web toolsets from plain chat or load them only when the owner's words need them.",
         "The pane and hand-off behaviour depends on these rules: every existing assist test passes; add a test that the user "
         "message no longer carries the rules.",
         "Wiring: agent_profiles.ts writes overlord-assist.toml only when it is missing today, so an installed machine would keep "
         "the old prompt: upgrade an existing file (keep the owner's model line). wire_ui_overlord.test.ts (l.51) and "
         "skills_home.test.ts pin its toolsets list: update them to the new list.", TESTS1ST],
  test="a turn's user message is under 1.5k chars for plain chat; the system prompt holds the rules once; pane_act and hand-off "
       "cases pass",
  out="the model choice (s7 report)."),
 dict(key="s5b", who="t3-agy", pts=3, wave=6, after=["s5", "p1", "c1"],
  title="v1.1.2 F5b R200 show the reply word by word under the reply bubble while it is written",
  owns=[MS + "assist-panel.mjs", MS + "assist-panel.css", MS + "assist_stream_r200.test.mjs", UB + "assist_stream_r200.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=[UI + SPEED.format(f="F5, page half") + TR("trail ask 'Thinking poll 1.5 s assist-panel'"),
         "While a turn runs, poll GET /mission/api/assist/partial every 250 ms and show the growing text under 'Thinking…'; the "
         "final answer replaces it. Stop cuts the stream. No half steps for pane_act turns (the server sends none).", TESTS1ST],
  test="a stub partial route makes the text grow in 3 polls and the final answer replaces it; Stop ends polling",
  out="the server half (s5)."),
 dict(key="d", who="t3-agy", pts=4, wave=7, after=["c1", "e"],
  title="v1.1.2 R198-D canvas: Terminal and Assigned tasks as sources grouped by machine; no card-size buttons",
  owns=[MS + "canvas-slots.mjs", MS + "canvas-view.mjs", MS + "card-size.mjs", MS + "card-size.test.mjs", MS + "terminal.mjs",
        MS + "terminal.css", MS + "terminal.test.mjs", MS + "canvas-view.test.mjs", MS + "r180-one-canvas.test.mjs",
        MS + "r180-owner-pick.test.mjs", MS + "r180-canvas.test.mjs", UB + "terminal.static.test.ts",
        f"{P}/mission/src/canvasstate/static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=[UI + "Why: R198 " + R198 + " section 1 'Canvas', card D. " + TR("trail skeleton aux/packages/mission/static/canvas-slots.mjs"),
         "One canvas whose source picker is grouped by machine and lists every pane, tab, Terminal, Assigned tasks and Plan "
         "(nothing hidden, 8 Dec rule); delete card-size.mjs and its test (b1 already dropped its use); the Terminal card shell "
         "goes, the terminal shows as a source; a one-line 'now' feed under the canvas. r180-owner-pick passes with no assertion "
         "removed.", "Delete card-size.mjs only when grep -rn card-size aux/packages finds no importer: b1 drops it from operate.*, "
         "e from minion-operate.* and the minion_pages.ts whitelist (that is why this card waits for e).", TESTS1ST],
  test="the picker lists every source grouped by machine; terminal as a source runs a command; screenshot r198-canvas-picker.png",
  out="the header (c1)."),
 dict(key="e", who="t3-claude", pts=5, wave=6, after=["c1", "l1"],
  title="v1.1.2 R198-E minion page stripped; Stop for this machine; read-only mode chip; whitelist every new file",
  owns=[MS + "minion-operate.html", MS + "minion-operate.mjs", MS + "minion-operate.css", AN + "minion_pages.ts", AN + "minion_pages.test.ts",
        MS + "minion-operate.test.mjs", MS + "minion_r196.test.mjs", MS + "ext-update.test.mjs", MS + "v101_d68_d69.test.mjs",
        MS + "v104-pageui.test.mjs", f"{P}/mission/src/minionui/static.test.ts", MS + "r192_width.test.mjs",
        UB + "r192_width.static.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=[UI + "Why: R198 " + R198 + " section 1 'Minion page', card E, review fixes 6.2 and 1.7. " +
         TR("trail skeleton aux/packages/aux-node/src/minion_pages.ts", "trail ask 'minion stop route ops/stop'"),
         "Strip Watch/Learn, Memory, Name + Open app, min/max, the empty terminal slot, Clear finished, Show older, per-task "
         "Mission chat links, Join (Restart agents stays in Settings). Add Stop (this machine only; check what the stop route "
         "does today) with the stopped banner, and a read-only mode chip: dashed, aria-readonly, 'Mode · set on the overlord'. "
         "Task cards show machine and mission names, never ids. minion_r196 keeps proving the mission chat exists (in Talk to).",
         "minion_pages.ts whitelist adds stop.mjs, stop.css, mode.mjs, mode.css, terminal.mjs and pre-adds floating.mjs, "
         "floating.css, and drops card-size.mjs (min/max and the chat Maximize button leave minion-operate.mjs; card d deletes "
         "the file after you); a test proves every script and stylesheet the minion pages load is whitelisted. Use the D20 stub "
         "docs/ux/v111-d20/r196-stub.mjs; do not contact effibit01.", TESTS1ST],
  test="whitelist test passes; Stop stops this machine only; the chip is not a button; no raw ids; screenshots "
       "r198-after-minion.png and r198-stopped-minion.png",
  out="floating mode (g)."),
 dict(key="mui", who="t3-agy", pts=3, wave=6, after=["m12", "b1"],
  title="v1.1.2 M10-M12 Memory page: Lessons and Workflow skills lists, read-only, with where each came from",
  owns=[MS + "memory.mjs", MS + "memory.css", MS + "memory.test.mjs", MS + "memory_v112.test.mjs", UB + "memory_v112.static.test.ts",
        f"{P}/mission/src/memory/**", AN + "memory.ts", AN + "memory_v112_lists.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=[UI + "Why: M10-M12, design " + MDES + " section 0. " + TR("trail skeleton aux/packages/mission/static/memory.mjs",
            "trail ask 'memory page routes mission/src/memory'"),
         "Read-only lists: Lessons (sentence, from task + result, helped / hurt, 'from <machine>' when shared) and Workflow "
         "skills (name, 'used n of 2 to keep' / kept / retired). Changes by chat words only (no new buttons).",
         "Wiring: add the two lists to MEMORY_LISTS and the routes in mission/src/memory/memory_http.ts; their data comes through "
         "aux-node/src/memory.ts (the lessons action of memory.manage from m10b, lesson_use counts). The minion page uses "
         "nodeMemoryHttp through minion_pages.ts (card e owns it): if that needs a change, stop and say so.", TESTS1ST],
  test="stub data renders both lists with counts and source machine; no button changes data; screenshot 1440x900",
  out="the jobs (m10a-m12)."),
 # ------------------------------------------------------------------ wave 7
 dict(key="s8", who="t3-claude", pts=5, wave=7, after=["s6"],
  title="v1.1.2 F8+F9 R200 no second model call for a plain-words reply; one small file per chat instead of assist.json",
  owns=[AS + "assist.ts", AS + "assist.test.ts", AS + "assist_eperm_r162.test.ts", AS + "assist_store_atomic.test.ts",
        AS + "assist_store_r200.test.ts", AN + "missions.test.ts", AN + "missions_rerun.test.ts", AN + "missions_abilities.test.ts", AN + "missions.ts",
        f"{P}/mission/src/plan/r12_one_run.test.ts", f"{P}/mission/src/plan/r171_owner_style_plan.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=[SPEED.format(f="F8 then F9") + TR("trail ask 'parseReply retryPrompt'", "trail ask 'assist.json load save saveKeep'"),
         "F8: for operate/browser, a reply with no JSON but plain words is taken as say (no pane_act), no second model call.",
         "F9: one file per chat session under the assist state folder instead of rewriting the 409 KB assist.json twice per turn; "
         "a one-time move of the old file (kept as .bak), atomic_file writes, the R162 EPERM retry kept. Readers of assist.json "
         "in aux-node missions code read through the same load.",
         "Wiring: aux-node/src/missions.ts reads assist.json itself (R171 ownerChatNotes, ~l.988): switch it to the new load; "
         "mission/src/plan/r12_one_run.test.ts reads assist.json from disk and r171_owner_style_plan.test.ts uses an assist.json "
         "fixture: update both to the per-chat files.", TESTS1ST],
  test="a plain-words reply costs one model call; a turn writes only its chat's file; an old assist.json is moved once and "
       "nothing is lost; EPERM twice still saves",
  out="streaming (s5)."),
 dict(key="g", who="t3-claude", pts=5, wave=7, after=["s5b", "e", "b2"],
  title="v1.1.2 R199-G floating mode in the browser (Fullscreen API): panel on the app, drag to corners, never steals focus",
  owns=[MS + "floating.mjs", MS + "floating.css", MS + "floating.test.mjs", UB + "floating.static.test.ts", MS + "operate.html",
        MS + "operate.mjs", MS + "minion-operate.mjs", MS + "assist-panel.mjs", LEARN],
  accept=ACC("mission"),
  steps=[UI + "Why: R199, design " + R198 + " sections 1 'R199 floating mode', 3 card G, 6 (4.2-4.5, 2.6, 2.7). Cheng's pick: the "
         "browser Fullscreen API version. " + NOTNOW + " " + TR("trail ask 'assist panel host operate canvas'"),
         "Enter by chat words (a2) and by the full-screen icon, leave by words and the icon; drag snaps to 4 corners 20 px from "
         "the edges; idle 78% / active 94% (tokens from b2); an approval forces solid and never moves focus; Stop on the pill and "
         "panel acts at once, the pill turns red with Resume; Esc: navigator.keyboard.lock(['Escape']) where supported, else a "
         "message; one hotkey plus 'Move to corner'; focus order Stop, Take over, chat input; Recording · Stop pill while learn "
         "runs; Take over toggles to Give back; reduced-motion branch; measured pixel contrast of idle text over white, #808080 "
         "and a busy photo (fail -> 85% or solid behind text). floating.* are already whitelisted (e).", "Cheng 11 Dec (verbatim): \"don't forget the full app page and floating chat for minion also\". The minion page (minion-operate.html/.mjs) gets the SAME full-screen app mode with the floating chat as the overlord: the app fills the screen, the floating panel holds that machine's chat (and, after R205, the picked mission's chat), Stop for this machine, Take over, the read-only mode chip and the Apprentice step approval card (answered here on the minion). One test on the minion page proves it.", TESTS1ST],
  test="enter/leave by words and icon; corner snap; approval never takes focus; screenshots r199-*.png at 1440x900 and 1920x1080",
  out="card H (always-on-top Windows window): not in v1.1.2."),
 # ---- 11 Dec effibit01 v1.1.1 Part A findings (docs/e2e-effibit01/2026-12-11/failures-v111.md, harness 5c73e67)
 dict(key="l1", who="t3-agy", pts=2, wave=2, after=["r0"],
  title="v1.1.2 L1 aux log: one info line per pane/tab open and close (who, source, pane id)",
  owns=[f"{P}/aux-node/src/minion_pages.ts", f"{P}/aux-node/src/minion_pages_panelog.test.ts", f"{P}/mission/src/browserext/service.ts",
        f"{P}/mission/src/browserext/panelog.test.ts", LEARN],
  accept=ACC("aux-node", "mission"),
  steps=["11 Dec effibit01 A12: the agent opened example.com, the pane was gone 5 s later, and trellis-aux.log could not say "
         "who closed it (it has no pane lines at all). " +
         TR("trail ask 'minion open-app close-app openTab'", "trail ask 'browser_ext tab removed pane closed'"),
         "Log one info line msg 'pane opened' / 'pane closed' with pane_id, source (browser_ext|kheira), opened_by "
         "(owner|agent|mission|attached), closed_by (owner tab close|agent|api|restart), and the app origin only "
         "(no path, no query, no page text). No behaviour change.", TESTS1ST],
  test="open + close of a browser_ext pane and a kheira pane each write exactly one opened and one closed line; a tab "
       "closed in the browser says closed_by 'owner tab close'; no URL query or path in the line",
  out="any change to how panes open or close."),
 # ---- 11 Dec exploring fixes. Cheng (verbatim): "Yes ads the 4 fixes to v1 .1.2" = fixes 1-4 of EXC "The fix I would make now".
 # x3, x5, x4 share objective.ts / explore_skill.ts / wire_learn.ts: chained x3 -> x5 -> x4 (x2 -> x5 for wire_learn.ts).
 dict(key="x2", who="t3-claude", pts=3, wave=1, after=[],
  title="v1.1.2 X2 exploring: a failed or timed-out network capture start never blocks the next run on that tab",
  owns=[f"{P}/browser-ext/src/debugger_driver.ts", f"{P}/browser-ext/test/learn_ext.test.ts", f"{P}/browser-ext/test/netcapture_orphan_x2.test.ts",
        f"{P}/browser-ext/test/manifest.test.ts", f"{P}/mission/src/learn/apilearn.ts", f"{P}/mission/src/learn/apilearn.test.ts",
        f"{P}/mission/src/learn/apilearn_unstick_x2.test.ts", AN + "wire_learn.ts", AN + "wire_learn_unstick_x2.test.ts", LEARN],
  accept=ACC("browser-ext", "mission", "aux-node"),
  steps=["Why: " + EXC + " cause 1 and fix 1. Repeat 2 on effibit01: 'cannot look at the app's network: the browser did not "
         "answer in 30 s'; repeat 3: 'Network capture is already running on tab 128652370'. The start timed out on the Kheira "
         "side, so no handle came back and apilearn.ts finally (it stops only when a handle exists) sent no stop, while the add-on "
         "finished starting the capture later. Every later exploring run on that tab fails until the tab is reloaded. " +
         TR("trail skeleton aux/packages/browser-ext/src/debugger_driver.ts", "trail ask 'openCapture startNetCapture stopNetCapture'",
            "trail ask 'learn_api_start learn_api_stop'"),
         "Kheira side: in the add-on branch of openCapture (aux-node/src/wire_learn.ts) a start that throws (time-out or "
         "error) sends a stop for that pane in the background (not awaited, errors ignored) before the error goes back, so the "
         "failure reply is not 30 s slower. apilearn.ts finally keeps stopping a kept-but-unused handle as today; its test proves "
         "a failed open leaves nothing running and the owner's reply text is unchanged.",
         "Add-on side: debugger_driver.ts startNetCapture on a tab that already has a capture stops the old one (drops its "
         "listeners, its calls are not sent) and starts fresh, instead of refusing. Kheira already refuses a second learn on "
         "one pane (E_CONFLICT in apilearn.ts), so the old one can only be an orphan. Watch me keeps its refusal.",
         "Do not bump the add-on version (static/manifest.json, CURRENT_EXT_VERSION): the release does. manifest.test.ts "
         "and learn_ext.test.ts pass with no assertion removed; an old add-on (no change) is still helped by the Kheira-side stop. "
         "No change to the 8-minute budget or the one approval.", TESTS1ST],
  test="a stub add-on that answers the start after the time-out gets a stop for that tab; a second start on a tab with an orphaned "
       "capture succeeds and only the new capture's calls are sent; Watch me still refuses a second start",
  out="exploring's choices (x3, x4); the log lines (x5); the e2e A16 rule (harness test)."),
 dict(key="x3", who="t3-agy", pts=3, wave=1, after=[],
  title="v1.1.2 X3 exploring: the 27 page-address keys are tried once, not every run; re-open only on a newer app version",
  owns=[f"{P}/mission/src/learn/explore_skill.ts", f"{P}/mission/src/learn/objective.ts", f"{P}/mission/src/learn/explore_skill.test.ts",
        f"{P}/mission/src/learn/explore_stale_x3.test.ts", f"{P}/mission/src/learn/objective_address_x3.test.ts",
        f"{P}/mission/src/learn/look_address_d109a.test.ts", f"{P}/mission/src/learn/objective.test.ts",
        f"{P}/mission/src/learn/r158_plan_journal.test.ts", f"{P}/mission/src/learn/explore_covered_r152.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: " + EXC + " section 2 and fix 2. The page address keys of God's Eye View (v, lat, lon, ... direct) become items "
         "named like: The v setting in the address (seed.ts). The address way finds no control named bi or kf, fails at once "
         "(0 presses), and comes back every run: explore_skill.ts #decide sets anyStale when ANY attempt ever was on an older app "
         "build, and these items have one from 6 Dec. They never reach gave up either (click stays at 1 fail). " +
         TR("trail skeleton aux/packages/mission/src/learn/explore_skill.ts", "trail ask 'stale anyStale lastStale decide'",
            "trail ask 'address way overlap no control on the screen'"),
         "explore_skill.ts: a way is re-opened only when ITS LATEST attempt is stale (older app build or 7 days), not when any "
         "attempt ever was; the failed and left alone branches use that per-way rule.",
         "objective.ts: an address-key item (source address) with no matching on-screen control ends as left alone with why "
         "'not a control: a page address setting', presses 0, recorded once; it is no longer counted as a failure or listed in "
         "the owner's 'I skipped' sentence, and it stays left alone until the app build changes.",
         "Old journals load unchanged (no journal field renamed or removed). Fixture built like the 11 Dec journal: 27 keys with "
         "one old-build attempt each, plus style with only a current-build one. No change to the 8-minute budget or the "
         "approval.", TESTS1ST],
  test="with that fixture a run tries none of the 27 keys again on the same build and style stays skipped; a newer build "
       "re-opens them once; an address key with no control is left alone with 'not a control', 0 presses, not a failure",
  out="re-checking skills (x4); the capture (x2); logging (x5)."),
 dict(key="x5", who="t3-agy", pts=2, wave=2, after=["x2", "x3"],
  title="v1.1.2 X5 aux log: one info line per exploring try (item, way, outcome, seconds)",
  owns=[f"{P}/mission/src/learn/objective.ts", f"{P}/mission/src/learn/objective_trylog_x5.test.ts", AN + "wire_learn.ts",
        AN + "wire_learn_trylog_x5.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: " + EXC + " fix 4: run 6 made 7 browser tries in 9 minutes and nothing in trellis-aux.log says where the time "
         "went. Pane open / close lines exist since card l1 (merged): reuse that logger, createLogger from aux-sdk/src/log.ts as "
         "mission/src/browserext/service.ts does for 'pane opened'; not stderr (stderr never reaches the aux log). " +
         TR("trail ask 'pane opened createLogger browserext service'", "trail ask 'exploreObjectives featureTrail pushCov'"),
         "objective.ts: an optional onTry callback called once per try with item name, way (tool, read, address, click), "
         "outcome (covered, failed, left_alone, not_reached), presses and ms; no page text, no typed value, no URL path or query. "
         "wire_learn.ts passes it to exploreObjectives and writes one info line msg 'explore try' with those fields (seconds "
         "with one decimal) plus the app origin.",
         "No behaviour change; journals unchanged; no change to the 8-minute budget or the approval.", TESTS1ST],
  test="a stub explore with 3 tries (one click ok, one address left alone, one time-out) writes exactly 3 'explore try' lines "
       "with item, way, outcome and seconds >= 0; no URL query, path or typed value in them",
  out="pane lines (l1, merged); re-checks (x4 logs them through this line)."),
 dict(key="x4", who="t3-claude", pts=5, wave=3, after=["x5"],
  title="v1.1.2 X4 exploring re-checks saved skills (own test) and counts them as tries; closing message says how many",
  owns=[f"{P}/mission/src/learn/explore_skill.ts", f"{P}/mission/src/learn/objective.ts", f"{P}/mission/src/learn/explore_recheck_x4.test.ts",
        f"{P}/mission/src/learn/explore_covered_r152.test.ts", f"{P}/mission/src/learn/explore_skill.test.ts",
        f"{P}/mission/src/assist/explore_chat.ts", f"{P}/mission/src/assist/explore_chat_d110a.test.ts",
        f"{P}/mission/src/assist/explore_chat_tries_x4.test.ts", f"{P}/mission/src/assist/explore_chat_skilltest.test.ts",
        AN + "wire_learn.ts", AN + "wire_learn_recheck_x4.test.ts", AN + "wire_learn_skilltest_ext.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: " + EXC + " fix 3. Cheng 11 Dec: 'The check should not be about new skills as there are already existing but how "
         "many skills were tried and it can repeated.' Today a covered item whose skill is saved and working is skipped "
         "(covered), so a second run shows almost no work. " +
         TR("trail ask 'coveringStatus covered skip known status'", "trail ask 'skill test run replay outcomeOfReplay'",
            "trail ask 'is finished, but no steps were recorded'"),
         "explore_skill.ts: a covered item with a working saved skill gets a new action recheck (instead of skip covered), "
         "after the not-yet-tried items. wire_learn.ts runs that skill's own saved test through the existing skill test path "
         "(no second runner, no model call); a pass keeps it covered, a fail marks the skill not working as a test run does "
         "today. Each re-check is a try in the journal (way recheck) and writes one x5 'explore try' line.",
         "explore_chat.ts closing message states the count: 'I made N tries: X new items, Y re-checks of saved skills (Z still "
         "work), W failed; T not reached.' New skills are reported, not required.",
         "Re-checks run inside the same 8-minute budget (unchanged) and the same one approval; a re-check never changes the "
         "app's data (a skill whose test would change data is not re-run, and the message says so). Old journals load "
         "unchanged (recheck is a new value; a reader that does not know it ignores it).", TESTS1ST],
  test="a journal with 5 covered items and working skills gives 5 re-check tries (4 pass, 1 fail -> not working); the closing "
       "message names the tries count; a change-data skill is not re-run; the time limit still stops the run",
  out="the e2e A16 rule (harness e2e-effibit01.py, separate); the capture (x2)."),
# ---- 11 Dec set 2 (EXC section 3, harness 277483c): Edge crashed, Kheira said E_UNAVAILABLE and logged nothing.
# x6 shares service.ts with l1 and wire_learn.ts with x2/x5/x4: chained after x4 (-> x5 -> x2, x3) and l1.
dict(key="x6", who="t3-agy", pts=2, wave=4, after=["x4", "l1"],
 title="v1.1.2 X6 Edge gone: say plainly 'Edge is not running' and log one line per add-on connect / disconnect",
 owns=[AN + "browser_ext.ts", f"{P}/mission/src/browserext/service.ts", AN + "wire_learn.ts",
       AN + "browser_ext_edgegone_x6.test.ts", f"{P}/mission/src/browserext/addonlog_x6.test.ts",
       AN + "browser_ext.test.ts", AN + "browser_ext_d104.test.ts", AN + "pane_route.test.ts",
       AN + "wire_ui_minion.test.ts", f"{P}/mission/src/browserext/browserext.test.ts", f"{P}/mission/src/browserext/open_tab.test.ts",
       f"{P}/mission/src/openapp/auto.test.ts", f"{P}/mission/src/openapp/kheira_names.test.ts",
       f"{P}/mission/src/openapp/minion.test.ts", f"{P}/mission/src/openapp/service.test.ts", LEARN],
 accept=ACC("aux-node", "mission"),
 steps=["Why: " + EXC + " section 3 and x6. Edge crashed on effibit01: opening the app said E_UNAVAILABLE 'no browser pane "
        "controller on this node' and trellis-aux.log had no line, so the owner had to guess Edge was gone. " +
        TR("trail skeleton aux/packages/aux-node/src/browser_ext.ts", "trail ask 'endSession disconnected hello session'",
           "trail ask 'notOpenedText unavailable no browser pane controller'"),
        "service.ts: one info line msg 'browser add-on connected' at hello and 'browser add-on disconnected' when a session "
        "ends (reason, browser, ext_version, tabs), through l1's 'pane opened' logger (createLogger, not stderr); no URL or page text.",
        "browser_ext.ts: one exported helper edgeNotRunningText(machine) = \"Edge is not running on <machine>: open Edge and "
        "the God's Eye View tab, then ask again\" (app name when known, else 'the app'). "
        "With no add-on connected, pane open, attach and the E_UNAVAILABLE path use it instead of 'no browser pane controller' "
        "/ 'the browser is not connected'; code stays E_UNAVAILABLE. Never-paired keeps 'not set up'.",
        "wire_learn.ts: exploring (and Learn) that cannot reach the tab because no add-on is connected answers with that same "
        "sentence. Re-pin every owned test on the old text; remove no other assertion. No change to waits, the add-on or the budget.", TESTS1ST],
 test="with no add-on connected, opening an app and starting exploring both answer 'Edge is not running on <machine>: open "
      "Edge and the ... tab, then ask again' with code E_UNAVAILABLE; a session hello then close writes exactly one "
      "'browser add-on connected' and one 'browser add-on disconnected' info line; never-paired keeps 'not set up'",
 out="starting Edge from Kheira; the 'link to Kheira' wording of the core-publish warning; the capture (x2); exploring's choices."),

 # ---- R202 (Cheng 11 Dec): saying/typing approve answers the waiting approval (cause proven, harness 22ebd12)
dict(key="r202", who="t3-claude", pts=3, wave=6, after=["c1", "s5"],
 title="v1.1.2 R202 approve by words: 'approve' or 'yes', typed or said, answers the waiting card; no new agent turn",
 owns=[AS + "api.ts", AS + "mission_words.ts", AS + "approve_by_words_r202.test.ts", AS + "api.test.ts",
       AS + "r194_no_cross_talk.test.ts", AN + "wire_ui_minion.ts", AN + "wire_approve_words_r202.test.ts",
       AN + "agent_chat_approvals.test.ts", AN + "r80_chat_approvals.test.ts", LEARN],
 accept=ACC("aux-node", "mission"),
 steps=["Why: R202. Cause proven in " + D + "docs/e2e-effibit01/2026-12-11/"
        "r202-approve-by-words.md: POST /mission/api/assist never checks the chat's pending approvals, so the words become a new "
        "agent turn and the card stays pending. Voice uses the same POST (no panel change). " +
        TR("trail ask 'STOP_WORD cancelForChat approvalsForChat'", "trail skeleton aux/packages/mission/src/assist/mission_words.ts"),
        "mission_words.ts: export approvalWordOf(text): 'approve' | 'deny' | undefined, a FIXED grammar (no model): approve, approved, "
        "yes, yes approve, ok go, go ahead, I approve, approve it/the mission/the plan/step N; deny, denied, reject. Not a bare 'no'; "
        "never with a negation or question (reuse NOT_AN_ANSWER); polite head/tail and end punctuation allowed; at most 5 words.",
        "api.ts POST: right after the STOP_WORD line and BEFORE actionsOf(...).handle: when approvalWordOf(b.text) and deps.approvals, "
        "take the pending ones of approvalsForChat(deps, typedIn(b, mission)) (R194: this chat's only). Exactly one: "
        "approvals.decide(id, word, by) and answer {msg_id, say: 'Approved: <first summary line>.' / 'Denied: ...', patch: null}, "
        "the owner line and the answer saved in the chat (same as a coded answer); assist.ask is NOT called. Two or more: one line "
        "naming them, 'click the one you mean', nothing decided. None: go on as today.",
        "wire_ui_minion.ts: the minion page's own POST does the same check first (its approvals dep adds decide).",
        "Re-pin owned tests on the old 'yes goes to the agent' behaviour; remove no other assertion. Ship the failing test of the "
        "investigation doc unchanged (approve_by_words_r202.test.ts) plus deny, two-pending, none-pending, other-mission (R194: "
        "a card of mission B is never decided from mission A's chat or the Overlord chat) and 'don't approve' cases.", TESTS1ST],
 test="the doc's 4 cases go green + deny / two / none / other mission / negation; wire_approve_words_r202.test.ts through the real "
      "overlord wiring: plan card of m1 waits, 'approved' in m1's chat -> approved once, no agent turn; one minion-page case",
 out="a1's destructive confirm cards (click-only), D17 and plan 'Change' (buttons), any panel change."),

 # ---- R203 Mission Run 3 findings (causes proven, harness cafc6f1)
dict(key="r203b", who="t3-agy", pts=1, wave=6, after=["c1"],
 title="v1.1.2 R203-B: the overlord sends the mission name in every task, so the minion stops saying 'Unnamed mission'",
 owns=["aux/packages/mission/src/plan/fanout.ts", "aux/packages/mission/src/plan/work.ts", "aux/packages/mission/src/plan/resume.ts",
       "aux/packages/mission/src/plan/mission_name_r203b.test.ts", AN + "r196_minion_missions.test.ts", LEARN],
 accept=ACC("aux-node", "mission"),
 steps=["Why: R203-B: effibit01 listed Mission Run 3 as 'Unnamed mission'. Proven: D20 reads body.mission_name (task_context.ts l.317) "
        "but fanout.ts l.201/210/223 and work.ts workTaskBody never write it; D20's test writes it by hand. " + TR("trail ask 'mission_name workTaskBody fanout create'"),
        "Add mission_name: missionPlainName(mission) (work.ts l.41) to every task body fanout.ts, work.ts (workTaskBody + clean-up) and "
        "resume.ts create; omit it when the plain name is only the mission id.",
        "r196_minion_missions.test.ts: one case builds the task through the real fanout body (no hand-written mission_name) and the minion "
        "Talk to lists 'Mission Run 3'.", TESTS1ST],
 test="mission_name_r203b.test.ts: fanout (1 step, many steps, clean-up) and takeWork bodies carry mission_name; r196 wiring case green",
 out="minion-side code (D20 already reads it), renaming missions."),

dict(key="r203c", who="t3-claude", pts=3, wave=7, after=["r202"],
 title="v1.1.2 R203-C: one mission, one chat history on every page (Mission, Operate, side panel)",
 owns=[AS + "api.ts", AS + "one_chat_per_mission_r203c.test.ts", AS + "api.test.ts", AS + "r194_no_cross_talk.test.ts", LEARN],
 accept=ACC("mission"),
 steps=["Why: R203-C: the owner's lines of Mission Run 3 sit in assist-operate-<id> while the Mission page reads assist-mission-<id> "
        "(assist.ts sessionId l.774, 25 Nov); a GET with no screen reads assist-null-<id>. " + TR("trail ask 'sessionId history assist-'"),
        "api.ts GET with a mission_id and no explicit session_id: merge deps.assist.history of 'mission', 'operate' and 'browser' for that "
        "mission by time, de-duplicated by msg_id (read only; writes and assist.json keys unchanged, no migration; assist.ts not touched: "
        "s-chain owns it). Without mission_id: as today.",
        "GET with no or unknown screen -> 400 E_BAD_REQUEST 'screen is required' (never the empty assist-null key).", TESTS1ST],
 test="one_chat_per_mission_r203c.test.ts: owner line typed on Operate shows on the Mission page GET and the side panel GET of that mission, "
      "never in another mission's; GET without screen -> 400",
 out="merging stored keys on disk, the Overlord chat (no mission), assist.ts."),

dict(key="r203d", who="t3-agy", pts=2, wave=8, after=["r202", "s8"],
 title="v1.1.2 R203-D: a step ask cancelled because the mission ended says why, and the overlord logs what ended each run",
 owns=[AN + "missions.ts", "aux/packages/mission/src/runner/run.ts", "aux/packages/fleet/src/queue/projection.ts",
       AN + "cancel_reason_r203d.test.ts", LEARN],
 accept=ACC("aux-node", "mission", "fleet"),
 steps=["Why: R203-D: run:4 / run:5 on effibit01 closed 'cancelled' with no reason and the overlord logged only 'run ... is not open'; "
        "what ended Mission Run 3 twice cannot be proven from the logs. " + TR("trail ask 'cancelAll taskCanceller task.cancel reason'"),
        "missions.ts taskCanceller: log info {msg:'mission run ended', mission_id, run, reason, by} once per cancelAll; the task.cancel "
        "payload already carries reason.",
        "run.ts: runApprovals.cancelTask(task_id, reason) stores the reason; the minion card and chat line read 'Cancelled: <reason>'.",
        "projection.ts l.288: a late report for a run that ended BLOCK_CANCELLED is logged at debug 'late report of a cancelled run', not "
        "warn (other 'not open' cases stay warn).", TESTS1ST],
 test="cancel_reason_r203d.test.ts: stop a running mission with a pending minion step ask -> one info log with reason and by; the ask "
      "closes cancelled with that reason; a late task.progress for that run logs at debug",
 out="changing when a mission may be re-planned (planRun rule stays), r203a's mirror."),

 # ---- R205 (Cheng 11 Dec): one session, one agent, one canvas per mission on a minion (design: research/v1.1-memory-skills/07-r205-one-agent-per-minion.md)

dict(key="r205a", who="t3-claude", pts=5, wave=9, after=["r203d"],
 title="v1.1.2 R205-A: one session per mission on a minion, with a brief holding the whole step list",
 owns=[MR + "mission_session.ts", MR + "run.ts", f"{P}/fleet/src/minion/intake.ts", MR + "r205a_one_session.test.ts",
       MR + "run.test.ts", MR + "steps.test.ts", MR + "steps_d109a.test.ts", MR + "run_stuck.test.ts", MR + "v1011_changi.test.ts",
       MR + "r148_verbose_steps.test.ts", MR + "r161_step_skills.test.ts", f"{P}/fleet/src/minion/intake_r205a.test.ts", LEARN],
 accept=ACC("mission", "fleet"),
 steps=["Why: R205 + R204 (owner's help mid-step reached an agent without the remaining steps). Design " + R205 + " sections 1, 2.1. " +
        TR("trail ask 'stepTurnText turnOf runSteps session_id'", "trail skeleton aux/packages/fleet/src/minion/intake.ts"),
        "mission_session.ts: MissionSession {id, agent, brief, step, talk, steer, cancel, busy} with ONE turn at a time (reuse "
        "assist/turn_queue.ts); missionSessions().of(mission_id) -> id 'mission:<mission_id>'.",
        "intake.ts: option sessionFor(task) -> mission tasks use 'mission:<mission_id>'; other tasks keep generateUuidV7(); steer/cancel "
        "follow e.session_id unchanged.",
        "run.ts: #runSteps sends the brief once per run (objective, mode, the WHOLE step list with done-when, app/pane, fixed rules); "
        "stepTurnText becomes 'Now do step N of M' + plan status block (done/now/next/skipped/changed, <= 15 lines) + D109b advice + R160 "
        "skills; runner notes (verdict, owner decision) ride the next turn. done-when check, idle cut-off, R183 pause, R197 asks, "
        "watch steps unchanged.",
        "Prove two mission tasks of two missions run at once on one machine (A8 TaskRunner); pin it.",
        "Re-pin owned tests that assert the old step prompt or one session per task; remove no other assertion.", TESTS1ST],
 test="r205a_one_session.test.ts: a 3-step task -> brief + 3 step turns all in session mission:m1; step 2's prompt lists steps 1-3 with "
      "1 confirmed; a second run of m1 uses the same session; mission m2 at the same time uses mission:m2; done-when and 3 s pause unchanged",
 out="owner words (r205b), the chat view (r205c), pane claims (r205d), rollover (r205e), UI."),

dict(key="r205b", who="t3-claude", pts=4, wave=10, after=["r205a", "r202"],
 title="v1.1.2 R205-B: the owner's words for a mission reach that mission's agent (steer or talk turn)",
 owns=[MR + "run.ts", MR + "mission_session.ts", f"{P}/mission/src/minionui/ui.ts", MR + "r205b_owner_words.test.ts",
       MR + "r112c_approval.test.ts", MR + "r195_owner_confirm.test.ts", MR + "r197_modes.test.ts", MR + "watch.test.ts",
       AN + "r205b_owner_words_wiring.test.ts", LEARN],
 accept=ACC("mission", "aux-node"),
 steps=["Why: R204/R205. Design " + R205 + " section 2.2. " + TR("trail ask 'steer NOT_RUNNING_NOTE asking replyOf steerMission'"),
        "run.ts steer(): coded answers first (Stop, r202 approve words for THIS mission's card, Apprentice Approve/Change/Skip/Stop, "
        "Retry/Skip, R195 'step N worked' / 'mission done', goto) exactly as today; then a running step turn -> #steerTurn into it; "
        "otherwise MissionSession.talk(text) and the answer goes to the mission chat; the runner waits for a talk turn before the next "
        "step's 3 s pause. Remove the kept-note path and the 'I did not understand' answer; a waiting ask stays waiting.",
        "ui.ts steerMission: unchanged route; the overlord's task.steer lands in the same order. Ship R204's failing test from "
        "docs/e2e-effibit01/2026-12-11/r204-step-help.md (if present) unchanged.", TESTS1ST],
 test="r205b_owner_words.test.ts: help typed during step 2 reaches step 2's turn and steps 3-4 still run; words typed while step 3's "
      "Apprentice ask waits get an answer that names step 4, the ask still waits; 'approved' answers the card with no agent turn; words "
      "for m2 never reach m1 (R194); wiring test through the real minion page POST",
 out="the chat view store (r205c), pane claims (r205d), UI."),

dict(key="r205c", who="t3-claude", pts=3, wave=11, after=["r205b", "r203b"],
 title="v1.1.2 R205-C: a minion's mission chat is a view of that mission's session, kept across restarts",
 owns=[f"{P}/mission/src/minionui/ui.ts", AN + "wire_ui_minion.ts", f"{P}/mission/src/minionui/r196_mission_chat.test.ts",
       AN + "r196_minion_missions.test.ts", AN + "r194_mission_chat.test.ts", f"{P}/mission/src/minionui/r205c_chat_view.test.ts", LEARN],
 accept=ACC("mission", "aux-node"),
 steps=["Why: R205 + 8 Dec 'nothing hidden'. Design " + R205 + " sections 2.4 and 3. " + TR("trail ask 'missionTalk missionChat missionSince'"),
        "ui.ts: GET mission chat = owner lines + agent replies read from the ledger session(s) mission:<id>[:seg] + task.progress step "
        "lines + this mission's approvals, by time; remove missionTalk/missionMsgNo. New chat = hide-before time only.",
        "No file migration (memory-only today); old uuid sessions stay readable in the ledger.", TESTS1ST],
 test="r205c_chat_view.test.ts: owner line + reply in m1 survive a page server restart; m2 shows none of them; New chat hides, "
      "session continues; r196/r194 pinned cases green",
 out="the machine chat (minion-page), UI layout."),

dict(key="r205d", who="t3-claude", pts=4, wave=11, after=["r205b"],
 title="v1.1.2 R205-D: one session per tab: a pane belongs to one mission; a second mission needing it waits",
 owns=[MR + "pane_claims.ts", MR + "run.ts", AR + "pane-host.ts", MR + "r205d_pane_claims.test.ts", AR + "pane-host.test.ts",
       AN + "r205d_agent_turn_pane.test.ts", LEARN],
 accept=ACC("mission", "agent-runtime", "aux-node"),
 steps=["Why: R205 two missions on one machine + 8 Dec one session per tab + R203 note (overlord agent_turn clicked a mission pane). "
        "Design " + R205 + " section 2.3. " + TR("trail ask 'panes stampPaneAction pane-host act session_id'"),
        "pane_claims.ts: pane_id -> owner session; app key (desktop app_id, attached tab R127) -> owner mission. run.ts claims what it opens "
        "and releases at endMission. pane-host act/snapshot from a non-owner session -> refused with the plain line of the design.",
        "A second mission needing a claimed app: one chat line, re-check every 10 s, after 2 min the owner question (Apprentice/Operator) "
        "or a stop with a report line (Supervisor).", TESTS1ST],
 test="r205d_pane_claims.test.ts: m2's pane_act on m1's pane refused; same desktop app -> m2 waits then gets it when m1 ends; "
      "agent_turn from the overlord chat cannot act on m1's pane (wiring test)",
 out="core-side leases, UI."),

dict(key="r205e", who="t3-agy", pts=3, wave=11, after=["r205b", "s4"],
 title="v1.1.2 R205-E: mission session warm on arrival, rollover when full, closed when the mission ends; measured",
 owns=[MR + "mission_session.ts", MR + "r205e_rollover.test.ts", AR + "session_warm_r200.test.ts", LEARN],
 accept=ACC("mission", "agent-runtime"),
 steps=["Why: R205 + R200 speed. Design " + R205 + " section 2.5. " + TR("trail ask 'warmSession context_usage compaction'"),
        "Warm mission:<id> (session.warm) when the task arrives. At a run's brief: used/window > 0.6 or >= 3 compactions -> segment "
        "mission:<id>:<n+1> seeded with brief + results digest (<= 40 lines). end(id) on mission done/archive: no more turns.",
        "Measure before/after on one 4-step run: step-1 first tool call ms and input tokens per step; numbers in the card result.", TESTS1ST],
 test="r205e_rollover.test.ts: fake usage 0.7 -> next run starts segment 2 with the digest; warm called on arrival; ended session refuses turns",
 out="the runtime's compaction itself."),

dict(key="r205f", who="t3-agy", pts=4, wave=12, after=["r205c", "e", "c1", "d17", "s5b", "g"],
 title="v1.1.2 R205-F: minion page mission picker: This machine + one entry per mission, own chat and canvas",
 owns=[MS + "minion-operate.html", MS + "minion-operate.mjs", MS + "minion-operate.css", MS + "minion_r196.test.mjs",
       MS + "minion_r205f.test.mjs", f"{P}/mission/src/minionui/static.test.ts", LEARN],
 accept=ACC("mission"),
 steps=[UI + "Why: R205 refined ('the UI need to be updated as well to support multiple missions'). Design " + R205 +
        " section 4 (needs only; dev2 designs the look first).",
        "Picker: This machine, then open missions (name, state, needs-you mark); picking shows that chat + only that mission's panes; "
        "input names its target; waiting-for-app line; reuse c1's kheira:mission-selected event and e's stripped page.", TESTS1ST],
 test="minion_r205f.test.mjs: two missions -> three entries; picking m2 shows m2's lines and panes only; typing goes to m2; real browser check",
 out="the overlord's machine view (r205g)."),

dict(key="r205g", who="t3-claude", pts=2, wave=13, after=["r205b", "r205d", "r205f"],
 title="v1.1.2 R205-G: overlord view of a minion lists its missions; Supervisor test of two missions on one minion",
 owns=[MS + "operate.mjs", MS + "r205g_minion_missions.test.mjs", UB + "r205g_minion_missions.static.test.ts", AN + "r205g_two_missions_e2e.test.ts", LEARN],
 accept=ACC("mission", "aux-node"),
 steps=[UI + "Why: R205. Design " + R205 + " sections 2.4 and 4 item 6.",
        "Overlord machine view: the missions running on that minion, each opening its mission chat.",
        "Supervisor e2e (no question asked): two missions, 3 steps each, on one fake minion; owner help typed into m1 at step 2; both "
        "finish all steps; no line of m1 in m2's chat.", TESTS1ST],
 test="r205g_two_missions_e2e.test.ts green; r205g_minion_missions.test.mjs: two missions listed for effibit01",
 out="new transport."),

]

UI_KEYS = {"r0", "a1", "a2", "b1", "b2", "c1", "c2", "d", "d17", "e", "f", "g", "p1", "s5b", "mui", "r205f", "r205g"}

TAIL7 = ("Do NOT connect to effibit01. Ryzen: only through /home/ngom/trellis-demo/ryzen-test.sh (tests) unless a step says more; never Kheira's own install there. MINION SIDE: Ryzen runs the overlord AND its own local minion (node n-local, fleet.ts selfRunner); every fix must work on both paths. TESTS ON RYZEN ONLY (owner rule): never run node --test / pnpm test / go test on this Linux box, not in a subagent either; commit, then /home/ngom/trellis-demo/ryzen-test.sh <worktree> <packages>.\\n"
         "Commit after each step.")
BRIEF = ("Kheira v1.1.2 (Cheng 11 Dec 'Let build': chat speed, minimal pages + floating mode, Apprentice step check, learning "
         "from experience). Find code with Trail first (trail ask / callers / skeleton, as shell commands). Tests first. Add a "
         "Trail learning. No deploy.")
NEW = {"talk-to.mjs", "chat-cards.mjs", "floating.mjs", "floating.css", "chat_actions.ts", "lessons.ts", "workflow.ts", "share.ts",
       "r200_chat_models.py", "2026-12-11-r200-chat-models.md", "2026-12-11-r198-chat-words.md"}
MAX_BODY = 6500  # "under ~6,000": b1 carries 20 test files it must rewrite (owns line ~1.6k chars)


def tier(c):
    """Cheng 10 Dec (conserve tokens): complex -> t3-claude Opus 5.5 high; normal -> t3-claude Sonnet 5.5 high or
    t3-agy Gemini 4 Hydrogen high; simple -> t3-agy Gemini 4 Hydrogen medium. Factory reads `tier:` (t3_runner)."""
    return c.get("tier") or ("complex" if c["pts"] >= 5 else "normal" if c["pts"] >= 3 else "simple")


def body(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"], "tier: " + tier(c)]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged first; build on main as it is then).\n\n" if c["after"] else "")
    return ("\n".join(head) + "\n\n" + BRIEF + "\n\n" + c["title"] + "\n\n" + after + COMMON + "\n\nSteps, in order:\n" + steps +
            "\n\nTest to write first: " + c["test"] + "\n\nOut of scope: " + c["out"] + "\n\n" + TAIL7 + "\n")


def _overlap(a, b):
    if a == b:
        return True
    for x, y in ((a, b), (b, a)):
        if x.endswith("/**") and (y.startswith(x[:-2]) or y == x[:-3]):
            return True
        if fnmatch.fnmatch(y, x) and "*" in x:
            return True
    return False


def ancestors(by, k, acc=None):
    acc = set() if acc is None else acc
    for a in by[k]["after"]:
        if a not in acc:
            acc.add(a); ancestors(by, a, acc)
    return acc


def check():
    for c in CARDS:  # Cheng 10 Dec: simple tasks go to agy (Gemini 4 Hydrogen, medium); complex to Claude Opus 5.5
        if tier(c) == "simple":
            c["who"] = "t3-agy"
        elif tier(c) == "complex":
            c["who"] = "t3-claude"
    by = {c["key"]: c for c in CARDS}
    assert len(by) == len(CARDS), "duplicate key"
    pkgs = set()
    for d in os.listdir(os.path.join(REPO, P)):
        pj = os.path.join(REPO, P, d, "package.json")
        if os.path.exists(pj):
            pkgs.add(json.load(open(pj))["name"])
    warn = []
    for c in CARDS:
        k = c["key"]
        assert c["who"] in ("t3-claude", "t3-agy"), k
        assert c["wave"] in range(1, 14), k
        assert c["pts"] <= 5, (k, "split anything over 5 pts")
        assert all(a in by for a in c["after"]), k
        assert all(by[a]["wave"] < c["wave"] for a in c["after"]), (k, "dep must be in an earlier wave")
        assert len(c["title"]) <= 118, (k, len(c["title"]))
        assert c["accept"].endswith("&& echo accept-ok"), k
        assert LEARN in c["owns"], k
        assert "effibit" not in c["accept"], k
        if len(body(c)) > MAX_BODY:
            warn.append(f"TOO LONG {k}: {len(body(c))}")
        filters = set(re.findall(r"--filter (\S+)", c["accept"]))
        assert filters <= pkgs, (k, filters - pkgs)
        prose = body(c).split("\n", 4)[4]
        assert not m.FIELD_TOKENS.search(prose), (k, m.FIELD_TOKENS.search(prose).group(0))
        ui = any(o.startswith(f"{P}/mission/static/") and not o.endswith(".test.mjs") for o in c["owns"])
        assert ui == (k in UI_KEYS) or (k == "b2" and k in UI_KEYS), (k, "UI card list")
        if k in UI_KEYS:
            assert "First reviewer: dev2" in prose, (k, "UI card must name dev2")
        # a static page test needs a bridge under mission/src (the mission test glob runs only src/**/*.test.ts)
        if any(o.startswith(f"{P}/mission/static/") and o.endswith(".test.mjs") for o in c["owns"]):
            assert any(o.startswith(f"{P}/mission/src/") and o.endswith("static.test.ts") for o in c["owns"]), (k, "bridge")
        for o in c["owns"]:
            for flat in ("agent-runtime", "aux-node", "memory", "tools", "skills", "cli"):
                pre = f"{P}/{flat}/src/"
                if o.startswith(pre) and o.endswith(".test.ts") and "/" in o[len(pre):]:
                    raise AssertionError((k, "nested test never runs", o))
            if "*" in o or o == LEARN:
                continue
            if not os.path.isdir(os.path.join(REPO, os.path.dirname(o))):
                warn.append(f"{k}: new folder {os.path.dirname(o)}")
            elif not os.path.exists(os.path.join(REPO, o)) and not (o.endswith(".test.ts") or o.endswith(".test.mjs")
                                                                     or os.path.basename(o) in NEW or o.endswith(".json")):
                warn.append(f"{k}: owned file does not exist yet (new?): {o}")
    assert not [w for w in warn if w.startswith("TOO LONG")], [w for w in warn if w.startswith("TOO LONG")]
    for i, a in enumerate(CARDS):
        for b in CARDS[i + 1:]:
            shared = [(x, y) for x in a["owns"] for y in b["owns"] if x != LEARN and y != LEARN and _overlap(x, y)]
            if shared:
                assert a["wave"] != b["wave"], (a["key"], b["key"], "same wave, same file", shared[:2])
                assert a["key"] in ancestors(by, b["key"]) or b["key"] in ancestors(by, a["key"]), (a["key"], b["key"], shared[:2])
    return sorted(set(warn))


def main():
    rc = m.run_card_mod()
    warn = check()
    waves = [int(a.split("=", 1)[1]) for a in sys_argv0 if a.startswith("--wave=")]
    only = [k for a in sys_argv0 if a.startswith("--only=") for k in a.split("=", 1)[1].split(",")]
    if CREATE and len(waves) != 1:
        sys.exit("--create needs exactly one --wave=N (the orchestrator creates one wave at a time)")
    rows = []
    for c in CARDS:
        if waves and c["wave"] not in waves: continue
        if only and c["key"] not in only: continue
        b = body(c); o, a = rc.parse_card_fields(b)
        assert o == c["owns"] and a == c["accept"], (c["key"], o[:3], a[:60])
        assert rc.resolve_repo(b, "/x") == REPO, c["key"]
        c["_parsed"] = (len(o), len(b))
        rows.append(c)
        if not CREATE:
            continue
        cmd = ["hermes", "kanban", "--board", "trellis-harness", "create", c["title"][:118], "--assignee", c["who"],
               "--workspace", "dir:" + REPO, "--body", b, "--json"]
        p = subprocess.run(cmd, capture_output=True, text=True)
        if p.returncode != 0 or "{" not in p.stdout:
            sys.exit(f"{c['key']}: create failed: {p.stderr or p.stdout}")
        tid = json.loads(p.stdout[p.stdout.index("{"):])["id"]
        s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
                            "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
                            "--delivery-mode", "notify+wake", tid], capture_output=True).returncode
        print(c["key"], tid, c["who"], "ready", "sub", s)
    if CREATE:
        return
    if "--md" in sys_argv0:
        print("| Key | Title (plain words) | Pts | Tier / builder | After | Wave |\n|---|---|---|---|---|---|")
        for c in rows:
            t = c["title"].replace("v1.1.2 ", "").replace("|", "/")
            print(f"| {c['key']} | {t} | {c['pts']} | {tier(c)} / {c['who']} | {', '.join(c['after']) or '-'} | {c['wave']} |")
        return
    print(f"{'wave':<4} {'key':<5} {'who':<9} {'pts':>3} {'owns':>4} {'body':>5} {'ui':<3} {'after':<14} title")
    for c in rows:
        print(f"{c['wave']:<4} {c['key']:<5} {c['who']:<9} {c['pts']:>3} {c['_parsed'][0]:>4} {c['_parsed'][1]:>5} "
              f"{'UI' if c['key'] in UI_KEYS else '':<3} {','.join(c['after']) or '-':<14} {c['title']}")
    print()
    for w in sorted({c['wave'] for c in rows}):
        ws = [c for c in rows if c["wave"] == w]
        lanes = {l: [c for c in ws if c["who"] == l] for l in ("t3-claude", "t3-agy")}
        print(f"wave {w}: {len(ws)} cards, {sum(c['pts'] for c in ws)} pts | t3-claude {len(lanes['t3-claude'])} cards "
              f"{sum(c['pts'] for c in lanes['t3-claude'])} pts | t3-agy {len(lanes['t3-agy'])} cards "
              f"{sum(c['pts'] for c in lanes['t3-agy'])} pts")
    for l in ("t3-claude", "t3-agy"):
        ls = [c for c in rows if c["who"] == l]
        print(f"lane {l}: {len(ls)} cards, {sum(c['pts'] for c in ls)} pts")
    print(f"total: {len(rows)} cards, {sum(c['pts'] for c in rows)} pts, waves {len({c['wave'] for c in rows})}, "
          f"UI cards (dev2 first): {len([c for c in rows if c['key'] in UI_KEYS])}, longest body {max(c['_parsed'][1] for c in rows)} chars")
    for w_ in warn:
        print("note:", w_)
    print(f"{len(rows)} cards; every body parsed by fctl run_card (owns, accept, repo); no file owned twice in one wave; shared "
          "files chained by after - dry run only, nothing created")


if __name__ == "__main__":
    main()
