"""Kheira v1.1.1 factory cards (D1-D22): self-updating memory M7-M9 + abstain, V7 spend report, warning grouping, V5 doctor,
V2 release live check, upgrade/restart only when idle, the 10 Dec owner requests R191-R197 and the four 10 Dec bugs.
Cheng 10 Dec (verbatim): "Start the builds v1.1.1. New rules for the software factory, since 50% of claude work can now go to
ryzen machine directly. We can up the concurrently build to 4 tasks from 3."
Approved scope: trellis CHANGELOG R185, R188, R191-R197 and the 10 Dec "Bugs found" entries. Design (one section per card):
research/v1.1-memory-skills/05-v1.1.1-design.md. Waves sized for 4 builders: Ryzen takes 2 t3-claude cards at a time (fctl
offload_machine, PROFILES max_cards = 2), so every wave carries at least 2 t3-claude cards.
Written by ChiefEngineer (card t_411959b7), DRY RUN by default. Nothing here creates a card unless --create is given.
Usage: python3 research/v1.1-build/v111_cards.py [--wave=N] [--only=key,key]            dry run: parse check + table
       python3 research/v1.1-build/v111_cards.py --create --wave=N                      create ONE wave (orchestrator)
No two cards of one wave own the same file (asserted); cards that share a file are chained by `after` across waves, and the
orchestrator creates wave N only after wave N-1 has merged.
"""
import fnmatch, importlib.util, json, os, re, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.join(os.path.dirname(os.path.dirname(HERE)), "trellis")  # the trellis repo, not this folder
CREATE = "--create" in sys.argv
sys_argv0 = list(sys.argv)
spec = importlib.util.spec_from_file_location("v0111", os.path.join(REPO, "scripts/v0111_cards.py"))
sys.argv = ["x"]; m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
sys.argv = sys_argv0
P = "aux/packages"
LEARN = ".trail/learnings/**"
COMMON = m.COMMON.replace("docs/v0111-plan.md and ", "").replace("The evidence per item is in the owner's", "The owner's")
# Cheng 6 Dec (rule from day one): "Instead of reinventing the codes. I specifically ask that the harness take reference and codes
# from hermes and pi." Same block as v110.
REUSE = ("\n\nREUSE FIRST (owner rule from day one): before writing new code, look for the same thing in Hermes Agent "
         "(/home/ngom/.hermes/hermes-agent: Python, v1.0), in pi (the @earendil-works/pi-* packages under aux/node_modules/@earendil-works/) "
         "and in Kheira itself (trail ask: never add a second copy of a redaction, fingerprint, scan, schema check or install path). "
         "Hermes v1.0 deleted tools/delegate_tool.py, tools/mcp_tool*.py, tools/osv_check.py, tools/threat_patterns.py and "
         "tools/approval.py: never cite them. Port the design, data shapes and logic (translated to TypeScript or Go) instead of "
         "inventing a new one. Every commit carries one trailer line per source, e.g. \\\"Reuse: hermes agent/redact.py mask_secret -> "
         "<your file> (<what>)\\\" or \\\"Reuse: none - <searched> - <why it does not fit>\\\"; a new file over ~100 lines starts with a "
         "header comment naming its source (Hermes is MIT, Mem0 Apache-2.0, Mnemosyne MIT: keep the attribution).")
D = "/home/ngom/fleet-workspaces/trellis-harness/"
DESIGN = D + "research/v1.1-memory-skills/05-v1.1.1-design.md"
V111 = ("\n\nv1.1.1 RULES (every card): your card's section is in " + DESIGN + " (the card id D<n> is its heading; if that file is "
        "not readable on your machine, the steps here are complete). The owner's words: grep -n -E '^[|] (R185|R188|R191|R192|R193|"
        "R194|R195|R196|R197) ' CHANGELOG.md and the '10 Dec' entries under '## Bugs found'. Nothing slows a reply: inside a turn "
        "only what the answer needs; everything else is a background job of the background agent. Helpers have NO token or money "
        "limit (R189). The ledger stays append-only (ADR-004); node.db changes use the IF NOT EXISTS derived-table pattern of "
        "memory/src/db.ts, never a schema_version bump (rollback must keep working); every file write uses aux-sdk atomic_file. "
        "Owner pages are read-only; owner changes go through chat. No hidden session (R180); one canvas, one session per tab "
        "(Cheng 8 Dec). No cross talk (R194): a mission's lines, approvals and questions only in that mission's chat. Test "
        "globs: agent-runtime, aux-node, memory, tools and cli run only flat src/*.test.ts; aux-sdk runs only src/index.test.ts "
        "(import a new test there); mission and fleet run src/**/*.test.ts. If you add a handler, job kind, bus method, tool, "
        "route or page, register it in the live path in a file this card owns; if registration needs a file you do not own, "
        "stop and say so in the handoff (the orchestrator widens the card).")
COMMON = COMMON + REUSE + V111
F = "/home/ngom/.local/bin/kheira-accept"  # Cheng 5 Dec: card checks run on Ryzen (WSL); falls back to the capped Linux box
GO = "bash /home/ngom/trellis-demo/ryzen-test.sh . go"  # core: gofmt, vet linux+windows, go test, on Ryzen
UI = ("UI CARD. First reviewer: dev2 (Cheng 9 Dec: UI/UX work goes to dev2), Chief Engineer second. Real browser check "
      "(lesson D33): screenshots at 1440x900 with a stub API, attached to your handoff. ")


def ACC(*pkgs, go=False, py=None):
    parts = ([GO] if go else []) + ([F + " " + " ".join(f"--filter @trellis/{p}" for p in pkgs) + " test"] if pkgs else [])
    parts += [f"python3 -I {py}"] if py else []
    return " && ".join(parts) + " && echo accept-ok"


def TR(*qs):
    return "Find the code with Trail (shell): " + "; ".join(qs) + "."


TESTS1ST = "Tests first, each failing before the change. Run the unit tests the way your brief says (Ryzen only)."
PY1 = ("The python test in this card's check is the one light exception to tests-on-Ryzen (stdlib, temp dir, no node or go), "
       "like scripts/test_release.py; run nothing else here. ")

CARDS = [
 # ------------------------------------------------------------------ wave 1 (no deps)
 dict(key="d1", who="t3-claude", pts=5, wave=1, after=[],
  title="v1.1.1 D1 M8 facts with time: subject + kind, a new value closes the old one, 'what was true on <date>'",
  owns=[f"{P}/memory/src/db.ts", f"{P}/memory/src/projection.ts", f"{P}/memory/src/remember.ts", f"{P}/memory/src/recall.ts",
        f"{P}/memory/src/facts_time.test.ts", f"{P}/memory/src/evalset/cases-m8.json", f"{P}/aux-node/src/memory.ts",
        f"{P}/aux-node/src/memory_m8.test.ts", f"{P}/agent-runtime/src/recall_query.ts", f"{P}/agent-runtime/src/recall_query_m8.test.ts",
        f"{P}/tools/src/memory_manage.ts", f"{P}/tools/src/memory_manage_m8.test.ts", "schema/v1/aux-api.json", LEARN],
  accept=ACC("memory", "aux-node", "agent-runtime", "tools"),
  steps=["Why: plan M8 (R185) and design D1. memory_items already has valid_from, valid_to, supersedes (memory/src/db.ts ~235); "
         "it has no subject or kind. " + TR("trail skeleton aux/packages/memory/src/remember.ts", "trail ask 'memory item valid_from valid_to supersedes'",
         "trail callers remember", "trail ask 'recall include_closed since until'"),
         "remember (memory/src/remember.ts, bus memory.remember in aux-node/src/memory.ts ~492, schema/v1/aux-api.json) takes optional "
         "subject and kind (short lowercase strings, e.g. subject owner, kind timezone). A new open item with the same agent, subject and "
         "kind supersedes the open one automatically (the old row gets valid_to; history kept; one memory_write op close as today). "
         "A derived table memory_facts(agent_id, subject, kind, item_id, valid_from, valid_to) in DERIVED_SQL / DERIVED_TABLES, filled in "
         "projection.ts from the payload, rebuildable from the ledger. No schema_version bump.",
         "recall gets as_of (ISO date): valid_from <= t AND (valid_to IS NULL OR valid_to > t), closed items included for that query. "
         "agent-runtime/src/recall_query.ts (rules, no model) maps 'on <date>', 'back on <date>', 'what was ... in <month>' to as_of. "
         "tools/src/memory_manage.ts gains action history {subject, kind?}: the rows of that fact over time.",
         "Add evalset/cases-m8.json (6 cases: 3 'true on <date>', 3 knowledge update); print MEMEVAL m8_asof_ok=<n>/<n>.",
         "Reuse: mnemosyne core/triples.py TripleStore add / end / query (subject-predicate-object with valid times; shape only, "
         "no second store) -> memory/src/remember.ts, recall.ts (mnemosyne = ~/.hermes/mnemosyne-venv/lib/python3.14/site-packages/mnemosyne/).",
         TESTS1ST],
  test="owner timezone saved 2 Dec then 9 Dec: recall now returns the 9 Dec value, as_of 5 Dec returns the 2 Dec value; the old row "
       "has valid_to; history owner timezone lists both; a projection rebuild gives the same memory_facts rows; MEMEVAL m8 line prints",
  out="the save check deciding subject and kind (card D2); showing history on the Memory page (D5)."),
 dict(key="d7", who="t3-agy", pts=5, wave=1, after=[],
  title="v1.1.1 D7 V7 spend report by agent, mission and lane, CSV; a model with no price is 'unpriced', never 0",
  owns=[f"{P}/agent-runtime/src/usage.ts", f"{P}/agent-runtime/src/usage_unpriced.test.ts", f"{P}/aux-node/src/config.ts",
        f"{P}/aux-node/src/spend.ts", f"{P}/aux-node/src/spend.test.ts", f"{P}/aux-node/src/agents.ts", f"{P}/aux-node/src/wire_services.ts",
        f"{P}/cli/src/main.ts", f"{P}/cli/src/spend.ts", f"{P}/cli/src/spend.test.ts", LEARN],
  accept=ACC("agent-runtime", "aux-node", "cli"),
  steps=["Why: R188 final list v1.1.1 'Spend report by agent, mission, lane, CSV, unpriced never 0' and design D7. Today an unpriced "
         "model costs 0: aux-node/src/config.ts ~572 defaults every rate to 0, usage.ts ~85 multiplies. " +
         TR("trail skeleton aux/packages/agent-runtime/src/usage.ts", "trail ask 'catalog model rates price'", "trail ask 'budget status cli verb'",
            "trail ask 'outcomes table cost_usd mission_id'"),
         "A model whose catalog entry has no rate is unpriced: config.ts keeps the rate absent (not 0); the usage payload gets unpriced: true "
         "and no cost. Core budget totals stay as they are (core drops cost <= 0 already).",
         "New aux-node/src/spend.ts: sum per day by agent, by mission (outcomes.mission_id, memory/src/db.ts outcomes table), by lane (usage "
         "events; background tries from bg_job_run cost_usd, lane curation); a total with unpriced rows reads '$x + N unpriced calls'. Bus "
         "method spend.report {by, days} registered in aux-node/src/agents.ts BUS_EXTENSION_METHODS and wired in wire_services.ts.",
         "CLI: trellis spend [--by agent|mission|lane] [--days N] [--csv] in cli/src/spend.ts, registered in cli/src/main.ts (switch and USAGE "
         "text). CSV header date,agent,mission,lane,calls,tokens_in,tokens_out,cost_usd,unpriced_calls.",
         "Reuse: VAOS /home/ngom/mission-control/vaos_cost.py row_cost, aggregate, export_csv -> aux-node/src/spend.ts.", TESTS1ST],
  test="a fixture of priced, unpriced and background usage gives the right sums per agent, mission and lane; unpriced calls are counted "
       "apart and never add 0 as a price; --csv prints the header and one row per group; the bus method is listed in BUS_EXTENSION_METHODS",
  out="a spend page (later); core budget limits (unchanged)."),
 dict(key="d11", who="t3-claude", pts=3, wave=1, after=[],
  title="v1.1.1 D11 upgrade and restart wait until the machine is idle; install refuses a downgrade (check first)",
  owns=[f"{P}/fleet/src/minion/update.ts", f"{P}/fleet/src/minion/update_idle.test.ts", f"{P}/aux-node/src/wire_tail_minion.ts",
        f"{P}/aux-node/src/restart.ts", f"{P}/aux-node/src/restart_idle.test.ts", "packaging/get/install.sh", "scripts/test_install.py", LEARN],
  accept=ACC("fleet", "aux-node", py="scripts/test_install.py"),
  steps=["Why: R188 final list 'Upgrade/restart only when idle, refuse downgrade (check first)' and design D11. " +
         TR("trail skeleton aux/packages/fleet/src/minion/update.ts", "trail skeleton aux/packages/aux-node/src/restart.ts",
            "trail ask 'release apply newer than running EStaleEpoch'", "trail ask 'background gate isOpen idle'"),
         "Check first and quote it in the handoff: the design read found (a) the signed path already refuses a downgrade "
         "(core/internal/release/apply.go ~162, release.go Stage ~305 / Activate ~390), (b) packaging/get/install.sh and a .deb re-run "
         "have no version check, (c) fleet/src/minion/update.ts waits drain_s for fleet tasks only, not chat turns or background work, "
         "(d) aux-node/src/restart.ts has no idle check. Change only what your check confirms.",
         "Idle wait: update (dep isIdle wired in aux-node/src/wire_tail_minion.ts) and restart wait until no turn is open, no mission "
         "step runs and the background gate is open (aux-node/src/background_gate.ts isOpen, read only); at most 30 minutes, then a "
         "plain line 'not restarted: <what is running>; say restart now to do it anyway'. The owner's 'restart now' skips the wait. "
         "Never cut a live chat turn.",
         "install.sh: an older version over a newer one stops with 'Kheira <new> is installed; this is <old>. Not installed (downgrade). "
         "Use --allow-downgrade to do it anyway.' scripts/test_install.py covers it with its stubs.",
         "Reuse: Hermes v1.0 'restart only when idle' (grep -rn idle ~/.hermes/hermes-agent/hermes_cli | grep -i restart); VAOS "
         "min_from_version (grep -rn min_from_version /home/ngom/mission-control/scripts). " + PY1 + TESTS1ST],
  test="an update offered during a chat turn waits until the turn ends, then applies; a restart during a background job waits; the "
       "30 minute cap gives the plain line; restart now skips the wait; install.sh refuses 1.1.1 over 1.1.2 and --allow-downgrade passes",
  out="the signed release path (already refuses); fleet push scheduling."),
 dict(key="d12", who="t3-claude", pts=5, wave=1, after=[],
  title="v1.1.1 D12 one run per mission; only the current run's question; minion step lines reach its page (10 Dec bugs)",
  owns=[f"{P}/mission/src/plan/work.ts", f"{P}/mission/src/findings/consume.ts", f"{P}/mission/src/assist/assist.ts",
        f"{P}/mission/src/plan/r12_one_run.test.ts", f"{P}/aux-node/src/missions.ts", f"{P}/aux-node/src/fleet.ts",
        f"{P}/aux-node/src/wire_ui_overlord.ts", f"{P}/aux-node/src/missions_one_run.test.ts", f"{P}/aux-node/src/minion_step_lines.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: the 10 Dec bugs 'the mission auto restart again' (a new 8-step run sent to effibit01 at 12:30:45 while run 15 ran) and "
         "'effibit01's own page also showed no step lines'; design D12. " +
         TR("trail skeleton aux/packages/mission/src/plan/work.ts", "trail callers takeWork", "trail callers blockFor",
            "trail ask 'mission_task_states blocked final updated_at'", "trail callers ledgerFirstSender"),
         "Confirm the path first with a failing test: while a run of mission M is running, the overlord helper's take_work "
         "(assist.ts handOff ~1117, acceptWork ~1103) assigns a NEW task for M (takeWork, work.ts ~62, refuses only done/failed/judging). "
         "Say in the handoff whether the test shows it.",
         "takeWork refuses while M has a running, claimed or blocked task of its current run, answering 'Run <n> of <mission> is still "
         "running; stop it first or wait' (wired where workOpen is, wire_ui_overlord.ts ~697). A request for a NEW run of M becomes a "
         "plan card in M's chat (owner approval), never a direct assign. assist.ts handOff never hands out a mission's steps.",
         "missions.ts blockFor (~968) and approvalOf (~959) read only the current run (taskRun exists ~1575). When a run starts, "
         "findings/consume.ts marks every non-final row of older runs of M final with reason superseded, so an old question can never "
         "become current, be answered or be stopped in place of the current one. Compare updated_at as times, not text.",
         "Minion step lines: startMinion (missions.ts ~632) builds the runner with a bare ledgerFirstSender, so the runner's step lines "
         "never reach machineWork; wrap that sender like fleet.ts ~444 (machineWork.event(kind, payload) before send). The overlord path "
         "is unchanged.",
         "The live check of task 01a25e37 (key <mission>/chat/<nonce>, chat_work true) is the orchestrator's, not yours.",
         "Reuse: none expected (Kheira's own mission store); say what you searched.", TESTS1ST],
  test="take_work for a mission with a running run is refused and no task is assigned; a chat request for a new run gives one plan card "
       "and no assign; after a new run starts, a 9 Dec blocked row is final and blockFor returns the new run's question; the minion's GET "
       "/mission/api/assist returns the runner's step lines",
  out="who may answer a question and the chat words (card D14); the modes (D16)."),
 dict(key="d13", who="t3-agy", pts=2, wave=1, after=[],
  title="v1.1.1 D13 mission step lines appear within seconds after the plan approval (10 Dec bug, Agent Chat poll)",
  owns=[f"{P}/mission/static/assist-panel.mjs", f"{P}/mission/static/assist-panel-r13.test.mjs",
        f"{P}/mission/src/ui/assist_panel_r13.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=[UI + "Why: 10 Dec bug 'i now cannot see the steps overlord sending to effibit01 ... Initially was stuck without anything'; "
         "design D13. After Approve the approval closes and the 'plan approved' line is dropped, the newest line is older than 150 s, so "
         "the panel falls back to idlePollMs (12 s operate, 8 s minion). " +
         TR("trail skeleton aux/packages/mission/static/assist-panel.mjs", "trail ask 'currentPollIntervalMs livePollMs idlePollMs'"),
         "When a plan approval or Start succeeds (decideApproval ~760 and the start path), set liveUntil = now + 150 s; "
         "currentPollIntervalMs (~1185) treats liveUntil > now as live (livePollMs). Nothing else changes.",
         "Reuse: none (panel's own poll).", TESTS1ST],
  test="with fake timers: after Approve the next poll is within 3 s and polls stay at livePollMs for 150 s, then idle again",
  out="the Talk-to list and line labels (card D18)."),
 dict(key="d15", who="t3-agy", pts=2, wave=1, after=[],
  title="v1.1.1 D15 R197 check: what Apprentice, Operator and Supervisor do today (probe test, no product code)",
  owns=[f"{P}/mission/src/runner/r197_modes_probe.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: R197 (Cheng 10 Dec: the three modes are 'largely broken'); find what is broken first. A CHECK card: change NO product "
         "code. Design D15. " + TR("trail skeleton aux/packages/mission/src/trust/modes.ts", "trail skeleton aux/packages/mission/src/trust/run_approvals.ts",
         "trail callers taskNeedsStepApproval", "trail ask 'runner pause asking Retry Skip Stop'"),
         "Write mission/src/runner/r197_modes_probe.test.ts: the real runner with a stub pane and a 3-step plan, once per mode "
         "(advisor shown as Apprentice, operator, supervisor), for a plan-card task and a chat-work task. Record who is asked, on which "
         "machine (overlord or working machine), how many times, and whether a step can be changed before it runs. Print one line per "
         "mode: R197 mode=<m> asks_on=<overlord|minion|none> asks=<n> edit=<yes|no> chat_work_asks=<n>. Add the wanted behaviour "
         "(Apprentice: ask before every step and allow a change; Operator: exactly one ask on the working machine at the start; "
         "Supervisor: no ask on the working machine) as node:test todo tests.",
         "The handoff starts with 'R197 check:' and lists each gap, quoting the R197 lines from the Ryzen log. Expected from the "
         "design read: Apprentice asks at most once per mission and not after a plan card; no step can be changed; Operator's single "
         "approval is on the overlord; Supervisor still asks Retry/Skip/Stop and owner_ask on the minion; chat-work skips the plan "
         "approval; the Apprentice approval is cached per mission and mode (run.ts ~599)."],
  test="the probe runs the real runner for the three modes and prints the three R197 lines; the wanted behaviour is recorded as todo tests",
  out="any fix (card D16)."),
 # ------------------------------------------------------------------ wave 2
 dict(key="d2", who="t3-claude", pts=5, wave=2, after=["d1", "d7"],
  title="v1.1.1 D2 M7 save check: add / update / delete / no change in the background; conflicts flagged on both sides",
  owns=[f"{P}/agent-runtime/src/background/save_check.ts", f"{P}/agent-runtime/src/background/jobs.ts", f"{P}/agent-runtime/src/review.ts",
        f"{P}/agent-runtime/src/save_check.test.ts", f"{P}/agent-runtime/src/bg_jobs_bridge.test.ts", f"{P}/memory/src/db.ts",
        f"{P}/memory/src/projection.ts", f"{P}/memory/src/conflicts.test.ts", f"{P}/memory/src/evalset/save_check_fixture.jsonl",
        f"{P}/aux-node/src/memory.ts", f"{P}/aux-node/src/agents.ts", f"{P}/aux-node/src/sessions.ts", f"{P}/aux-node/src/memory_m7.test.ts",
        f"{P}/mission/src/memory/**", f"{P}/tools/src/memory_manage.ts", f"{P}/tools/src/memory_manage_m7.test.ts", LEARN],
  accept=ACC("memory", "agent-runtime", "aux-node", "tools", "mission"),
  steps=["Why: plan M7 (R185) and design D2 (decisions 1-2: in the background, never in the turn; a real conflict is flagged on both "
         "items and never deleted). " + TR("trail skeleton aux/packages/agent-runtime/src/background/jobs.ts", "trail callers runReviewJob",
         "trail ask 'reviewTools remember changeLine'", "trail ask 'JOB_RUNNERS bg job kind derive projection'"),
         "New job kind save_check, derived in memory/src/projection.ts from memory_write op add whose writer is not the background agent "
         "(dedupe per item), runner in agent-runtime/src/background/save_check.ts, registered in JOB_RUNNERS (background/jobs.ts) with a "
         "label in aux-node/src/sessions.ts BG_WHAT. The review job's own remember tool (reviewTools, jobs.ts ~189) calls the same function.",
         "Decision: rules first. Exact duplicate (same agent, normalised text) -> no change, 0 model calls. Nothing similar (memory.recall "
         "top hit below the recall floor) -> keep, 0 calls. Else ONE curation-lane call with the new item and the top 5 similar open "
         "items, answer JSON {action: add|update|delete|none|conflict, target, subject?, kind?, why <= 200 chars}, validated (anything "
         "else = no change + warn). update -> supersede the target; delete -> supersede with reason, only when the new text plainly "
         "retracts the old ('no longer', 'forget'); conflict -> one new ledger event memory_conflict {a, b, why} through a bus method "
         "memory.flag_conflict (aux-node/src/memory.ts, listed in agents.ts BUS_EXTENSION_METHODS), derived table memory_conflicts, "
         "both items stay open. subject and kind go into D1's fields. Every decision is a change line.",
         "The owner resolves a conflict in chat: tools/src/memory_manage.ts actions conflicts (list) and keep <ref> (supersedes the other "
         "side). mission/src/memory/** items route shows conflict_with per item (read-only).",
         "agent-runtime runs only flat src/*.test.ts, so background/jobs/{skill_health,failure_notes,health_rollback}.test.ts never ran: "
         "add agent-runtime/src/bg_jobs_bridge.test.ts importing them; if one fails, report it in the handoff, do not fix it here.",
         "Reuse: mnemosyne core/llm_conflict_detector.py validate_conflict_pair -> save_check.ts (pair check); Mem0 update prompt "
         "(Apache-2.0, ADD/UPDATE/DELETE/NONE) -> the decision prompt; VAOS librarian rule 'flag both sides, never delete a side'.",
         TESTS1ST + " Print MEMEVAL m7_dup_after=... m7_conflicts=... m7_lost=0."],
  test="20 saves of a fixture (5 duplicates, 4 updates, 2 retractions, 3 contradictions): duplicates end as one item, updates supersede, "
       "3 conflict pairs flagged with both items open, no item lost; 0 model calls for exact duplicates; a junk model answer gives no "
       "change; keep <ref> resolves a pair; the three old job tests now run through the bridge",
  out="the nightly pass (card D3); the Memory page view (D5)."),
 dict(key="d4", who="t3-agy", pts=3, wave=2, after=["d1"],
  title="v1.1.1 D4 recall abstains when nothing relevant is stored (relevance floor, no model in the turn)",
  owns=[f"{P}/memory/src/recall.ts", f"{P}/memory/src/recall_abstain.test.ts", f"{P}/agent-runtime/src/recall_abstain.test.ts", LEARN],
  accept=ACC("memory", "agent-runtime"),
  steps=["Why: the v1.1.0 deferred item; C11 report docs/research/2026-12-v1.1.0-memory-eval.md: abstain = 0.500. Recall has no absolute "
         "relevance floor (memory/src/recall.ts ~273-421: any one BM25 word match is a candidate, the top k always return). Design D4. " +
         TR("trail skeleton aux/packages/memory/src/recall.ts", "trail ask 'RECALL_WEIGHTS min_vec_score maxRrf'", "trail ask 'MEMEVAL abstain unanswerable'"),
         "Add RECALL_WEIGHTS.min_rel: before hits.push (~408) drop a hit whose fused score / maxRrf is under min_rel unless at least two "
         "lists found it, or its vector score is >= 0.35, or the date window matched. Tune min_rel on the eval set (keyword mode in CI, "
         "MiniLM when present on Ryzen). The turn already injects nothing when no hit is left (agent-runtime loop.ts ~1892): prove it "
         "in agent-runtime/src/recall_abstain.test.ts.",
         "Reuse: mnemosyne core/recall_diagnostics.py (metric names only). " + TESTS1ST +
         " Print MEMEVAL abstain=... recall_at5=...; if abstain >= 0.83 cannot be reached with recall_at5 at its floor, report both "
         "numbers; never lower a floor."],
  test="MEMEVAL abstain >= 0.83 (5 of 6 unanswerable cases) with recall_at5 not below floors.json; a single weak word match no longer "
       "injects a memory; a two-list hit still does",
  out="raising floors (card D6)."),
 dict(key="d8", who="t3-agy", pts=3, wave=2, after=[],
  title="v1.1.1 D8 warning grouping: Kheira's own warnings grouped by the shared failure fingerprint (x14 instead of 14 lines)",
  owns=[f"{P}/aux-sdk/src/warn_groups.ts", f"{P}/aux-sdk/src/warn_groups.test.ts", f"{P}/aux-sdk/src/index.ts", f"{P}/aux-sdk/src/index.test.ts",
        f"{P}/aux-sdk/src/log.ts", f"{P}/aux-node/src/logtail.ts", f"{P}/aux-node/src/logtail_groups.test.ts", f"{P}/cli/src/logs.ts",
        f"{P}/cli/src/logs_groups.test.ts", LEARN],
  accept=ACC("aux-sdk", "aux-node", "cli"),
  steps=["Why: R188 final list 'Warning grouping (same fingerprint for Kheira's own warnings)'; aux-sdk/src/fingerprint.ts line 2 says "
         "warning grouping reuses failureFingerprint byte for byte. Design D8. " +
         TR("trail skeleton aux/packages/aux-sdk/src/fingerprint.ts", "trail skeleton aux/packages/aux-sdk/src/log.ts", "trail callers LogRing",
            "trail skeleton aux/packages/aux-node/src/logtail.ts"),
         "aux-sdk/src/warn_groups.ts: group warn and error log records by failureFingerprint(component, code or message key, masked "
         "text) with count, first_at, last_at and one masked sample; used by the LogRing in log.ts (bounded: 500 groups, oldest out). "
         "Export from aux-sdk/src/index.ts; import the test from src/index.test.ts.",
         "log.tail (aux-node/src/logtail.ts) accepts grouped: true and returns the groups; cli/src/logs.ts gains --grouped printing "
         "'x14 <first line>  (first 09:12, last 11:40)'.",
         "Reuse: Kheira aux-sdk/src/fingerprint.ts failureFingerprint and normaliseErrorText (no second normaliser); VAOS server.py "
         "add_alert is what NOT to do (one row per alert).", TESTS1ST],
  test="200 warnings that differ only in numbers and ids give one group of count 200; the fp equals failureFingerprint for the same "
       "input; log.tail grouped returns it; trellis logs --grouped prints x200",
  out="showing groups in doctor (card D9)."),
 dict(key="d14b", who="t3-claude", pts=3, wave=4, after=["d14", "d18"],
  title="v1.1.1 D14b R194 leftovers: Overlord 'stop' spares mission approvals; helper approvals stay where asked",
  owns=[f"{P}/mission/src/assist/api.ts", f"{P}/mission/src/assist/approvals_limit.test.ts", f"{P}/mission/src/assist/assist.ts",
        f"{P}/mission/src/chat/api.ts", f"{P}/aux-node/src/wire_ui_overlord.ts", f"{P}/mission/src/assist/r194b_leftovers.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: R194 (Cheng 10 Dec: 'do not have cross talk. Approval will go to the mission chat only'). D14 merged with three "
         "R194 leftovers its reviewer listed (review of t_f9c19609): (1) 'stop' typed in the Overlord chat still calls "
         "approvals.cancelAll() (assist/api.ts, R113k pinned by approvals_limit.test.ts) and so denies a mission's pending approval: "
         "scope it to approvals that belong to no mission, and change that test to the new rule; (2) wire_ui_overlord.ts "
         "missionOfApproval maps EVERY approval with no mission to the live mission on that node, so the Overlord helper's own pane "
         "approval shows only in the mission chat and the chat that asked shows nothing: an approval belongs to a mission only when "
         "the mission's run made it; the helper's own stays in the chat that asked; (3) assist.ts codedAnswer ignores input.to: with "
         "Talk to set to a machine's agent, 'try again' / 'skip' must reach that agent, not the mission's waiting step (match the "
         "chat/api.ts post() rule). " + TR("trail callers cancelAll", "trail callers missionOfApproval", "trail callers codedAnswer"),
         "Test r194b_leftovers.test.ts: one case per leftover, each failing on main first."],
  test="Overlord-chat stop leaves a mission approval pending; helper approval shows in the chat that asked; Talk-to machine gets 'skip'",
  out="No mission approval is touched or shown outside that mission's chat."),
 dict(key="d14", who="t3-claude", pts=8, wave=2, after=["d12"],
  title="v1.1.1 D14 R194 no cross talk; mission chat words answer the waiting step; the helper reads only the mission's tab",
  owns=[f"{P}/mission/src/assist/assist.ts", f"{P}/mission/src/assist/api.ts", f"{P}/mission/src/assist/context.ts",
        f"{P}/mission/src/assist/mission_words.ts", f"{P}/mission/src/assist/r194_no_cross_talk.test.ts", f"{P}/mission/src/chat/api.ts",
        f"{P}/aux-node/src/missions.ts", f"{P}/aux-node/src/wire_ui_overlord.ts", f"{P}/aux-node/src/r194_mission_chat.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: R194 (Cheng 10 Dec: 'do not have cross talk. Approval will go to the mission chat only') and the 10 Dec bugs 'I talking "
         "to the mission not overlord' and 'it read the OVERLORD's own God's Eye View tab ... instead of effibit01's attached tab'. "
         "Design D14 and decision 8. " + TR("trail skeleton aux/packages/mission/src/assist/assist.ts", "trail ask 'applyNamePrefix Overlord'",
         "trail callers endMissionOnStop", "trail callers steerTask", "trail ask 'assist main canvas pane context read'"),
         "Approvals: GET /assist merges ChatApprovals into every history (assist/api.ts ~152); merge a mission's approvals only into that "
         "mission's chat; the Overlord chat shows no mission approval, question or step line.",
         "New mission/src/assist/mission_words.ts (code, not a model): retry / try again / again / skip / stop (and the existing Stop "
         "words) typed in a mission's chat while its current run waits on Retry/Skip/Stop answer that question through the chat steer "
         "path (chat/api.ts steerTask -> task.steer -> runner), with a plain reply ('Retrying step 4 on effibit01'). Used by assist.ts "
         "ask (before the model, next to endMissionOnStop ~1141) and by the mission chat POST without to (chat/api.ts ~281). Exposed to "
         "assist through a dep missionAct(mission_id, words, by) implemented in missions.ts and wired in wire_ui_overlord.ts. Card D19 "
         "adds 'done' words to the same module later.",
         "Other text in a mission's chat goes to the mission-scoped helper; its reply is named by the mission, never 'Overlord:'. In the "
         "Overlord chat, text about a mission gets 'That belongs to <mission>'s chat (Talk to -> <mission>)' and is never forwarded.",
         "The right tab: when mission_id is set, the helper reads only the tab of the mission's working machine (node from the current "
         "run's task assignee/claimed_by, as missions.ts nodeOfTask ~953): skip the main canvas read when its node is not that machine, "
         "refuse pane ops on other nodes, read that machine's run pane through the fleet pane route if one exists, else answer 'I cannot "
         "see effibit01's tab right now'. Never state a step or app state without a read in this turn (tighten assist/context.ts ~86).",
         "Reuse: none expected for routing; Kheira runner replyOf (runner/steps.ts ~727) is the word list to share, not copy.", TESTS1ST],
  test="two missions and the overlord: each mission's approval appears only in its own chat; 'try again' in mission A's chat while A waits "
       "reaches A's task as a retry; the same words in the Overlord chat change nothing in A; with the main canvas on n-local and the "
       "mission on effibit01 the helper never reads n-local's tab and says it cannot see the tab when no read route answers",
  out="the Talk-to list (card D18); 'mission done' and 'go to step N' (D19); the modes (D16)."),
 dict(key="d16", who="t3-claude", pts=8, wave=2, after=["d15", "d12"],
  title="v1.1.1 D16 R197 three modes on the working machine: Apprentice every step, Operator once, Supervisor never",
  owns=[f"{P}/mission/src/trust/**", f"{P}/mission/src/runner/run.ts", f"{P}/mission/src/runner/r197_modes.test.ts",
        f"{P}/mission/src/runner/r197_modes_probe.test.ts", f"{P}/mission/src/plan/fanout.ts", f"{P}/mission/src/plan/work.ts",
        f"{P}/mission/src/assist/approvals.ts", f"{P}/aux-node/src/wire_trust_minion.ts", f"{P}/aux-node/src/wire_trust_overlord.ts",
        f"{P}/aux-node/src/wire_ui_minion.ts", f"{P}/aux-node/src/r197_modes_wiring.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: R197, Cheng 10 Dec (verbatim): 'In apprentice, every steps on the effibit01 need to be check by the user and can be modify "
         "before going ahead. In operator mode effibit01 user need to approve one time at the start. For supervisor mode, is like current "
         "when overlord user approve, eddibit01 will just run without human intervention.' Read card D15's handoff and probe first "
         "(the 'R197 check:' gaps). Design D16 and decision 10 (one shared card: all three modes change the same gate). " +
         TR("trail skeleton aux/packages/mission/src/runner/run.ts", "trail callers taskNeedsStepApproval", "trail skeleton aux/packages/mission/src/trust/run_approvals.ts",
            "trail ask 'mission mode stamped task body fanout'"),
         "One gate in the runner from the mode stamped on the task (plan/fanout.ts ~149, plan/work.ts ~81). Apprentice: before EVERY step "
         "the working machine asks Approve / Change / Skip / Stop; Change carries the owner's edited step text, which runs and is recorded "
         "(edited_by owner). Operator: exactly one approval on the working machine at the start of the run, then steps run; a failed step "
         "still asks Retry/Skip/Stop. Supervisor: the overlord plan approval is the only human step; no ask on the working machine; a "
         "failed step is retried once, then the run stops and reports in the mission chat (no waiting question); Cedar hard gates stay.",
         "Approvals are per run, never cached per mission (run.ts ~599 cache covered run 15's successor); chat-work tasks pass the same "
         "gate; a mode change applies from the next step. trust/run_approvals.ts gains the step text and an edit decision; the minion "
         "approval route (aux-node/src/wire_ui_minion.ts) and assist/approvals.ts accept it. wire_trust_minion.ts gives the mode to the "
         "gate. Approvals show only in that mission's chat (R194).",
         "Flip D15's todo tests to normal tests; add mission/src/runner/r197_modes.test.ts end to end with a fake overlord and minion.",
         "Reuse: none expected (Kheira's own trust modes); say what you searched.", TESTS1ST +
         " The live proof on a real install is the orchestrator's e2e after D17 merges; do not touch Kheira's install on Ryzen."],
  test="Apprentice 3 steps: 3 asks on the minion and a changed step runs with the new text; Operator: exactly 1 ask on the minion at the "
       "start and none per step; Supervisor: 0 asks on the minion, a failure retries once then stops with a report line; a second run "
       "needs a new approval; a chat-work task passes the same gate; D15's todo tests pass",
  out="the edit box in the chat (card D17); the minion mission chat (D20)."),
 # ------------------------------------------------------------------ wave 3
 dict(key="d3", who="t3-claude", pts=5, wave=3, after=["d2"],
  title="v1.1.1 D3 M9 nightly sleep pass: day's chats -> facts and lessons, merge near duplicates, every change listed",
  owns=[f"{P}/agent-runtime/src/background/jobs/sleep.ts", f"{P}/agent-runtime/src/background/jobs.ts", f"{P}/agent-runtime/src/sleep_job.test.ts",
        f"{P}/memory/src/projection.ts", f"{P}/memory/src/sleep_jobs.test.ts", f"{P}/aux-node/src/background.ts", f"{P}/aux-node/src/sessions.ts",
        f"{P}/aux-node/src/memory.ts", f"{P}/aux-node/src/agents.ts", f"{P}/aux-node/src/memory_m9.test.ts", LEARN],
  accept=ACC("memory", "agent-runtime", "aux-node"),
  steps=["Why: plan M9 (R185) and design D3 (decision 4: nothing deleted automatically). " +
         TR("trail ask 'DAILY_KINDS curator health_sweep failure_notes'", "trail ask 'SCHEDULED_KINDS stale kinds'",
            "trail skeleton aux/packages/agent-runtime/src/background/jobs/failure_notes.ts", "trail ask 'changeRows bg_job_run changes'"),
         "Daily job kind sleep: add to DAILY_KINDS and BG_KIND_ORDER (memory/src/projection.ts ~361-367), SCHEDULED_KINDS "
         "(aux-node/src/background.ts ~52), BG_WHAT (aux-node/src/sessions.ts), runner agent-runtime/src/background/jobs/sleep.ts "
         "registered in JOB_RUNNERS (background/jobs.ts).",
         "Input: the day's owner turns per agent from the ledger, never a turn of agent background or a silent scheduled run (K5). In "
         "chunks of 30 turns, one curation-lane call per chunk proposes facts and lessons; each goes through D2's save check. Near "
         "duplicates (same subject+kind, or the save check says update) are merged by supersede with the text kept. Items not recalled "
         "for 30 days get lower importance through a new bus method memory.set_importance (aux-node/src/memory.ts, listed in agents.ts); "
         "never closed. Stops at once on bg.stop with no half change.",
         "Every change is one change line with from = the source event id and up to 200 characters of the exact words (aux-node "
         "memory.ts #changeRows ~1229 shows it); 'undo <job_id>' reverses the whole pass (the failure_notes undo pattern, jobs.ts ~323).",
         "Reuse: mnemosyne core/beam.py sleep (consolidation steps); hermes agent/background_review.py _DO_NOT_CAPTURE_BLOCK -> sleep.ts "
         "prompt; Letta sleep-time (idea only).", TESTS1ST + " Print MEMEVAL m9_changes=... m9_closed=0 m9_quotes_ok=1."],
  test="a fixture day of 40 turns (2 background, 1 [SILENT]) gives saved facts whose change lines quote their source words; background "
       "and silent turns are never read; 2 near duplicates merge; no item closed except merges; undo restores all; bg.stop mid-pass leaves "
       "no half change; the sleep kind is listed as stale after 26 h without a run",
  out="the Memory page view (card D5)."),
 dict(key="d9", who="t3-agy", pts=3, wave=3, after=["d8"],
  title="v1.1.1 D9 V5 doctor: config ok, aux ready (not only alive), agents incl. the background one, warnings, JSON",
  owns=["core/cmd/trellisd/doctor.go", "core/cmd/trellisd/doctor_aux.go", "core/cmd/trellisd/doctor_aux_test.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: R188 final list 'Doctor: config, aux ready, agents incl. the background one, JSON' and design D9 (decision 6: extend "
         "trellisd doctor, no second doctor). " + TR("trail skeleton core/cmd/trellisd/doctor.go", "trail skeleton core/cmd/trellisd/doctor_checks.go",
         "trail ask 'aux socket bus call from core'"),
         "New core/cmd/trellisd/doctor_aux.go, called from runDoctor in doctor.go: config parses (core config and the aux config file, "
         "error names file and line); aux ready = a bus call answers (agent.list), not just a live process (health vs ready shown "
         "apart); agents found, including the background row and its state (sleeping / running / issues); the top 5 warning groups "
         "from log.tail grouped (card D8). --json carries every check; exit 1 on any error; plain words.",
         "Reuse: VAOS /home/ngom/mission-control/vaos_doctor.py build_report, probe_service -> doctor_aux.go.", TESTS1ST],
  test="with a fake aux socket: ready gives ok; a socket that accepts but never answers gives 'aux not ready' and exit 1; an agents list "
       "without the background row is an error; a bad config names the file and line; --json holds all checks",
  out="the release live check that runs doctor (card D10)."),
 dict(key="d18", who="t3-claude", pts=5, wave=3, after=["d13", "d14"],
  title="v1.1.1 D18 R193 Talk to = Overlord + open missions + other machines; mission lines named 'effibit01 · run 15'",
  owns=[f"{P}/mission/static/assist-panel.mjs", f"{P}/mission/static/assist-panel-r193.test.mjs", f"{P}/mission/src/ui/assist_panel_r193.static.test.ts",
        f"{P}/mission/src/assist/assist.ts", f"{P}/mission/src/assist/api.ts", f"{P}/mission/src/assist/mission_lines.ts",
        f"{P}/mission/src/assist/mission_lines_r193.test.ts", f"{P}/mission/src/chat/api.ts", f"{P}/aux-node/src/missions.ts",
        f"{P}/aux-node/src/wire_ui_overlord.ts", f"{P}/aux-node/src/r193_talk_to.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=[UI + "Why: R193, Cheng 10 Dec (verbatim): 'the agent chat should have overlord, the mission chats (one for each mission that not "
         "yet achieve or deleted), the other machine agents chat.' and the 10 Dec bug '15 Talk-to entries per old run, every step line "
         "labelled Chat agent'. Design D18. " + TR("trail ask 'drawTalk loadTargets talkTargets'", "trail callers missionLinesOf",
         "trail ask 'MissionChat agents tasks.list mission'", "trail ask 'fromLine agentName Chat agent fallback'"),
         "GET /mission/api/assist/talk returns exactly three kinds {kind: overlord|mission|machine, name, ...}: Overlord; one entry per "
         "mission that is not achieved and not deleted (new assist dep openMissions wired in wire_ui_overlord.ts ~801, from missions.list), "
         "named by the mission, a message there goes to that mission (D14 routing); one entry per other machine named by the machine. "
         "No task entries, no ids in any label or tooltip. MissionChat.agents() (chat/api.ts ~211) lists only the current run; the "
         "panel's 'Task agents' group (assist-panel.mjs ~1383) goes. Card D20 reuses this shape on the minion page: keep it one shape.",
         "Labels: MissionChat is built with machineName / selfName (missions.ts ~835, nodeNames ~866); missionLinesOf "
         "(mission_lines.ts ~54) sets agentName '<machine> · run <n>' from the line's from and refs.task_id -> run number "
         "(missions.ts runsOf / runNow ~885). The panel never shows 'Chat agent' for a mission line.",
         "Check at 1440x900 and 390 px wide.", "Reuse: none expected (Kheira's own panel).", TESTS1ST],
  test="15 old runs of one mission and 1 running give one mission entry; an achieved and a deleted mission are absent; effibit01 is listed "
       "by name; no entry text holds an id; every mission line is labelled '<machine> · run <n>'",
  out="the minion page mission chats (card D20); the approval edit box (D17)."),
 dict(key="d21", who="t3-agy", pts=2, wave=3, after=[],
  title="v1.1.1 D21 R192 Agent Chat keeps a fixed width; extra window width goes to the canvas (overlord and minion)",
  owns=[f"{P}/mission/static/operate.css", f"{P}/mission/static/minion-operate.css", f"{P}/mission/static/r192_width.test.mjs",
        f"{P}/mission/src/ui/r192_width.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=[UI + "Why: R192, Cheng 10 Dec (verbatim): 'the agent chat should remain constant size and not expand when the window is extended "
         "or maximized.' Today .operate-shell is a 12-column grid and #assist-panel spans 4 of 12 (operate.css ~369-413, "
         "minion-operate.css ~266-331). Design D21. " + TR("trail ask 'operate-shell grid assist-panel column'", "trail callers mountAssistMaximize"),
         "Both CSS files: .operate-shell grid-template-columns minmax(0,1fr) var(--chat-w, 420px); .operate-left column 1; #assist-panel "
         "column 2. The maximise button (mountAssistMaximize, operate.mjs ~369, minion-operate.mjs ~192) still works; phone width (390 px) "
         "keeps today's stacked layout. Screenshots at 1440, 2560 (maximised) and 390 px.",
         "Reuse: none (CSS).", TESTS1ST + " Existing layout tests (v0113_layout, card-size, r180-one-canvas) stay green."],
  test="the chat column's computed width is the same at 1440 and 2560 px on both pages; the canvas grows; 390 px stacks as before",
  out="anything inside the chat (cards D13, D17, D18)."),
 dict(key="d22", who="t3-agy", pts=2, wave=3, after=[],
  title="v1.1.1 D22 R191 minion Welcome page shows its real Nous state; no dead 'Sign in with Nous' button there",
  owns=[f"{P}/mission/static/welcome.mjs", f"{P}/mission/static/welcome_r191.test.mjs", f"{P}/mission/src/ui/welcome_r191.static.test.ts",
        f"{P}/mission/src/minionui/ui.ts", "core/internal/fleetd/frontdoor_nous.go", "core/internal/fleetd/frontdoor_nous_r191_test.go", LEARN],
  accept=ACC("mission", go=True),
  steps=[UI + "Why: R191 (Cheng 10 Dec: effibit01's Nous sign-in button is greyed and not clickable; 'yes add it in'). welcome.mjs "
         "renderNousAuth disables the button for role minion (~616) and fetchNousStatus returns early (~690). Design D22. " +
         TR("trail ask 'MinionReport nousStatusPass'", "trail skeleton aux/packages/mission/static/welcome.mjs", "trail ask 'minion welcome route'"),
         "On a minion show one of 'Signed in through the overlord', 'Waiting for the overlord' or 'Using the API key' from "
         "nousauth.MinionReport. Pick the path that needs no new route if it carries the state: the minion GET /mission/api/welcome "
         "(minionui/ui.ts ~377) adds nous {state, line} from fleet.status; else /ops/setup/nous/status (frontdoor_nous.go nousGuard ~39) "
         "answers minions with MinionReport. No token value ever reaches the page. The overlord page is unchanged.",
         "Reuse: Kheira welcome.mjs and N1c/N1f patterns.", TESTS1ST],
  test="each of the three states renders its line on a minion with no Sign in button; the overlord page still has its button",
  out="Nous sign-in itself (v1.1.0 N1)."),
 # ------------------------------------------------------------------ wave 4
 dict(key="d5", who="t3-agy", pts=3, wave=4, after=["d1", "d2", "d3"],
  title="v1.1.1 D5 Memory page: conflict pairs, fact history, sleep-pass changes with their source words (read-only)",
  owns=[f"{P}/mission/static/memory.mjs", f"{P}/mission/static/memory.css", f"{P}/mission/static/memory_v111.test.mjs",
        f"{P}/mission/src/ui/memory_v111.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=[UI + "Why: M7-M9 'every change is listed on the Memory page with the exact words it came from'; design D5. Fields come from "
         "D1 (fact history), D2 (conflict_with) and D3 (change lines with from). " +
         TR("trail skeleton aux/packages/mission/static/memory.mjs", "trail ask 'memory page changes list'"),
         "Read-only: flagged pairs side by side with the hint 'tell Kheira: keep 3f2a'; a fact row shows 'since 9 Dec (before: ...)'; "
         "the background changes list shows the quoted source words and the undo words. No Edit, Delete, Keep or other button.",
         "Reuse: Kheira memory.mjs list pattern (C10).", TESTS1ST],
  test="a stub API renders a conflict pair, a fact with history and a sleep change with its quote, on overlord and minion; no action button",
  out="changing memory from the page (never: changes go through chat)."),
 dict(key="d6", who="t3-agy", pts=2, wave=4, after=["d1", "d2", "d3", "d4"],
  title="v1.1.1 D6 memory report: before vs after on Ryzen (abstain, M7, M8, M9); floors raised, ceilings never up",
  owns=["docs/research/2026-12-v1.1.1-memory-eval.md", f"{P}/memory/src/evalset/floors.json", LEARN],
  accept=ACC("memory", "agent-runtime", "aux-node"),
  steps=["Why: design D6, same method as the v1.1.0 C11 report (docs/research/2026-12-v1.1.0-memory-eval.md). " + TR("trail ask 'MEMEVAL floors'"),
         "Run the Ryzen tests at the v1.1.0 release commit (9f7c4e52) and at the v1.1.1 head with this card's packages; fill a before/"
         "after table from the MEMEVAL lines (abstain, recall_at5, m7_*, m8_*, m9_*, reply_* and bg_*), MiniLM beside keyword when the "
         "vendored model loads. Raise floors in floors.json to the new numbers; ceilings only go down. A missed target is reported as "
         "missed, never lowered.", "Reuse: none (a report over the C2 runner)."],
  test="the report has the table from two Ryzen logs (quoted run ids) and floors.json holds the raised floors",
  out="the live 7-day comparison (manual, after install)."),
 dict(key="d10", who="t3-agy", pts=3, wave=4, after=["d9"],
  title="v1.1.1 D10 V2 release live check: the built bundle boots on an empty machine with 0, 1 and 3 agents",
  owns=["scripts/live_check.py", "scripts/test_live_check.py", "scripts/release.sh", LEARN],
  accept=GO + " && python3 -I scripts/test_live_check.py && echo accept-ok",
  steps=["Why: R188 final list 'Release live check on an empty machine' and design D10. No install-and-boot check exists "
         "(scripts/test_install.py uses stubs). " + TR("trail skeleton scripts/release.sh", "trail ask 'release leak scan SHA256SUMS'",
         "trail ask 'trellisd serve state dir port'"),
         "New scripts/live_check.py (stdlib): unpack dist/<version> (core binary, aux tar) into a temp root with an empty HOME and state "
         "dir; start trellisd serve on a free port; wait (60 s cap) for trellisd doctor --json ok (card D9); repeat with 0, 1 and 3 agent "
         "profiles; stop; run scripts/scan_release.py over the temp state and logs (owner terms must not appear); always remove the "
         "temp dir. scripts/release.sh runs it after the leak scan and before SHA256SUMS; --allow-dirty does not skip it.",
         "Reuse: VAOS /home/ngom/mission-control/scripts/export_release.py live_check -> scripts/live_check.py.",
         PY1 + "The real boot runs at release time (orchestrator), not in your test: the test uses stub binaries. " + TESTS1ST],
  test="with stub binaries: doctor ok gives pass; doctor failing gives exit 1 naming the profile count; an owner term in a temp log gives "
       "exit 1; the temp dir is always removed",
  out="signing (unchanged); the leak scan rules (V1)."),
 dict(key="d17", who="t3-agy", pts=3, wave=4, after=["d16", "d18"],
  title="v1.1.1 D17 R197 Apprentice step check in the chat: step text in an edit box, Approve / Change / Skip / Stop",
  owns=[f"{P}/mission/static/assist-panel.mjs", f"{P}/mission/static/assist-panel.css", f"{P}/mission/static/approvals_r197.test.mjs",
        f"{P}/mission/src/ui/approvals_r197.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=[UI + "Why: R197 'every steps ... need to be check by the user and can be modify before going ahead'. D16 added the server side "
         "(run_approvals step text and the edit decision, the minion approval route). Design D17. " +
         TR("trail ask 'approval line render decideApproval'", "trail skeleton aux/packages/mission/static/assist-panel.mjs"),
         "On the working machine's mission chat, an Apprentice ask shows the step text in an edit box with Approve, Change, Skip and Stop; "
         "Change sends the edited text with the edit decision. Operator shows one line 'Start this run on <machine>?' with Approve / Stop. "
         "Plain words, keyboard reachable, phone width ok.", "Reuse: Kheira approvals-in-chat pattern.", TESTS1ST],
  test="a stub Apprentice ask renders the edit box with the step text; Change posts the edited text; Operator renders one start line; "
       "screenshots at 1440x900 and 390 px",
  out="the gate itself (card D16)."),
 dict(key="d19", who="t3-claude", pts=5, wave=4, after=["d14", "d16", "d18"],
  title="v1.1.1 D19 R195 the owner declares a mission or step successful in its chat; learned as a confirmed success",
  owns=[f"{P}/mission/src/assist/mission_words.ts", f"{P}/mission/src/runner/run.ts", f"{P}/mission/src/runner/steps.ts",
        f"{P}/mission/src/runner/r195_owner_confirm.test.ts", f"{P}/mission/src/judge/confirm.ts", f"{P}/mission/src/web/types.ts",
        f"{P}/aux-node/src/missions.ts", f"{P}/aux-node/src/r195_owner_confirm.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: R195, Cheng 10 Dec (verbatim): 'I should be able to say the mission is successful thru the chat agent and not always saying "
         "cannot confirm mission objectives which will not learn.' Design D19. " + TR("trail callers judgeMission", "trail callers finishByItself",
         "trail ask 'mission_goal_confirmed confirmed by owner'", "trail ask 'endLearn learnEnd confirmed stepTry'"),
         "mission_words.ts (from D14) adds: mission words 'the mission is done', 'mission successful', 'it worked' and step words "
         "'step <n> worked', 'step <n> is done', and 'go to step <n>'. Mission: new ownerConfirm(mission, actor) in missions.ts "
         "(MissionWebService in web/types.ts): cancel open tasks (taskCanceller ~1074), record mission_goal_confirmed by the owner, end "
         "the mission achieved through judge/confirm.ts override (human actor); the report reads 'confirmed by the owner' (~1603).",
         "Step: a new owner reply worked in runner/steps.ts (~727) for the paused step: result confirmed with way owner, learn ended "
         "confirmed (the skill kept and marked working), the planner journal records a confirmed try (missions.ts journalStepResults). "
         "Check the learn token is not already ended unconfirmed before the pause; if it is, defer that end. 'go to step <n>' moves the "
         "run to step n (run.ts ~1194). The owner's word never turns a step the owner said failed into a success. After a confirm the "
         "agent no longer says 'cannot confirm the mission objectives'.",
         "Reuse: Kheira judge/confirm.ts override and plan_journal recordTry; nothing to port from Hermes.", TESTS1ST],
  test="'the mission is done' while judging ends the mission achieved with 'confirmed by the owner' and confirmed journal tries; 'step 4 "
       "worked' while step 4 waits confirms it and marks the learned skill working; a step the owner said failed stays failed; 'go to "
       "step 5' moves the run",
  out="sharing the learned skill across machines (v1.1.2 M12)."),
 dict(key="d20", who="t3-claude", pts=5, wave=4, after=["d12", "d16", "d18", "d22"],
  title="v1.1.1 D20 R196 a chat per mission on each minion's page: every command and step from the overlord",
  owns=[f"{P}/mission/src/chat/task_context.ts", f"{P}/mission/src/chat/minion_agents.ts", f"{P}/mission/src/minionui/ui.ts",
        f"{P}/mission/src/minionui/r196_mission_chat.test.ts", f"{P}/mission/static/minion-operate.mjs", f"{P}/mission/static/minion_r196.test.mjs",
        f"{P}/mission/src/ui/minion_r196.static.test.ts", f"{P}/aux-node/src/wire_ui_minion.ts", f"{P}/aux-node/src/r196_minion_missions.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=[UI + "Why: R196, Cheng 10 Dec (verbatim): 'At the minions chat there should be a mission chat as well for me to see what are "
         "command ms and mission coming down from overlord.' D12 made the runner's step lines reach machineWork; D18 fixed the Talk-to "
         "shape. Design D20. " + TR("trail skeleton aux/packages/mission/src/chat/task_context.ts", "trail ask 'machineWork lines WorkLine'",
         "trail skeleton aux/packages/mission/src/chat/minion_agents.ts"),
         "WorkLine carries mission_id and the mission name (from the task assign). Minion GET /mission/api/minion/missions lists the open "
         "missions this machine got work for (from machineWork tasks grouped by mission); GET /mission/api/assist?mission_id= filters; "
         "the minion's /assist/talk answers in D18's shape (Overlord + one entry per mission); routes registered in minionui/ui.ts "
         "handle and wire_ui_minion.ts. minion-operate.mjs selects a mission chat (panel setMission). That chat shows every command, "
         "step and instruction from the overlord and what this machine did; words typed there steer the mission's current task "
         "(minion steer route); that mission's approvals show only there.",
         "Reuse: none expected (Kheira's minion page).", TESTS1ST],
  test="two missions sending work to one minion give two mission chats on its page, each with only its own lines and approvals; a new step "
       "line shows within one poll; a reply steers the right task",
  out="the overlord's own list (card D18)."),
]

UI_KEYS = {"d5", "d13", "d17", "d18", "d20", "d21", "d22"}

TAIL7 = ("Do NOT connect to effibit01. Ryzen: only through /home/ngom/trellis-demo/ryzen-test.sh (tests) unless a step says more; never Kheira's own install there. MINION SIDE: Ryzen runs the overlord AND its own local minion (node n-local, fleet.ts selfRunner); every fix must work on both paths. TESTS ON RYZEN ONLY (owner rule): never run node --test / pnpm test / go test on this Linux box, not in a subagent either; commit, then /home/ngom/trellis-demo/ryzen-test.sh <worktree> <packages> (\"go\" for core).\n"
         "Commit after each step.")
BRIEF = ("Kheira v1.1.1 (Cheng 10 Dec: self-updating memory, ops checks, mission chat without cross talk, modes that work). "
         "Find code with Trail first (trail ask / callers / skeleton, as shell commands). Tests first. Add a Trail learning. No deploy.")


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
    for c in CARDS:  # Cheng 10 Dec: simple tasks go to agy (Gemini 4 Hydrogen, medium)
        if tier(c) == "simple":
            c["who"] = "t3-agy"
        elif tier(c) == "complex":  # complex tasks: Claude Opus 5.5
            c["who"] = "t3-claude"
    by = {c["key"]: c for c in CARDS}
    assert len(by) == len(CARDS), "duplicate key"
    pkgs = set()
    for d in os.listdir(os.path.join(REPO, P)):
        pj = os.path.join(REPO, P, d, "package.json")
        if os.path.exists(pj):
            pkgs.add(json.load(open(pj))["name"])
    warn = []
    for w in sorted({c["wave"] for c in CARDS}):
        pass  # Kheira never builds on Ryzen (aux/ is a reserved Windows name; Cheng 10 Dec), so no t3-claude quota
    for c in CARDS:
        k = c["key"]
        assert c["who"] in ("t3-claude", "t3-agy"), k
        assert c["wave"] in range(1, 5), k
        assert all(a in by for a in c["after"]), k
        assert all(by[a]["wave"] < c["wave"] for a in c["after"]), (k, "dep must be in an earlier wave")
        assert len(c["title"]) <= 118, (k, len(c["title"]))
        assert c["accept"].endswith("&& echo accept-ok"), k
        assert LEARN in c["owns"], k
        assert "effibit" not in c["accept"], k
        filters = set(re.findall(r"--filter (\S+)", c["accept"]))
        assert filters <= pkgs, (k, filters - pkgs)
        prose = body(c).split("\n", 3)[3]
        assert not m.FIELD_TOKENS.search(prose), (k, m.FIELD_TOKENS.search(prose).group(0))
        ui = any(o.startswith(f"{P}/mission/static/") and not o.endswith(".test.mjs") for o in c["owns"])
        assert ui == (k in UI_KEYS), (k, "UI card list")
        if ui:
            assert "First reviewer: dev2" in prose, (k, "UI card must name dev2")
        # a static page test needs its bridge in src/ui (the mission test glob runs only src/**/*.test.ts)
        if any(o.startswith(f"{P}/mission/static/") and o.endswith(".test.mjs") for o in c["owns"]):
            assert any(o.startswith(f"{P}/mission/src/ui/") and o.endswith(".static.test.ts") for o in c["owns"]), (k, "bridge")
        # flat test globs: a new test in a nested folder of these packages would never run
        for o in c["owns"]:
            for flat in ("agent-runtime", "aux-node", "memory", "tools", "cli"):
                pre = f"{P}/{flat}/src/"
                if o.startswith(pre) and o.endswith(".test.ts") and "/" in o[len(pre):]:
                    raise AssertionError((k, "nested test never runs", o))
            if "*" not in o and o != LEARN and not os.path.isdir(os.path.join(REPO, os.path.dirname(o))):
                warn.append(f"{k}: new folder {os.path.dirname(o)}")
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
    print(f"{'wave':<4} {'key':<4} {'who':<9} {'pts':>3} {'owns':>4} {'ui':<3} {'after':<16} title")
    for c in rows:
        print(f"{c['wave']:<4} {c['key']:<4} {c['who']:<9} {c['pts']:>3} {len(c['owns']):>4} {'UI' if c['key'] in UI_KEYS else '':<3} "
              f"{','.join(c['after']) or '-':<16} {c['title']}")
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
    print(f"total: {len(rows)} cards, {sum(c['pts'] for c in rows)} pts, UI cards (dev2 first): {len([c for c in rows if c['key'] in UI_KEYS])}")
    for w_ in warn:
        print("note:", w_)
    print(f"{len(rows)} cards; every body parsed (owns, accept, repo); no file owned twice in one wave; shared files chained by after "
          "- dry run only, nothing created")


if __name__ == "__main__":
    main()
