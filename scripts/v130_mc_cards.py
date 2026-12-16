"""Kheira v1.3.0 mission cards: factory cards mc1-mc9 (S1-S4, the sequence approval, the operator board).
Cheng 16 Dec (verbatim): "3) This is the main focus of V1.3.0 ... It should be similar to how you break a big task into smaller bite
and send it using kanban board a card ..."; "Mission Card approval: Agree with your recommendation"; "The planning by overlord will
produce sequence of the mission cards order. In apprentice mode, the users will take a look and approve the sequent of execution. In
operator mode, overlord agent decide like how you decide on what task go to who and what task get block. Use Kanban board."
Design: harness docs/v1.3.0/mission-cards-design.md, sections 2 (the card), 3.2 (slices), 8 (owner decisions, board, cards).
Written by ChiefEngineer (card t_f5943a50). DRY RUN by default; nothing is created unless --create is given.
This file loads scripts/v120_cards.py (the v1.3.0 list), appends mc1-mc9 and runs ITS check() over all cards, so a file shared with
a v13 card is chained by `after` (autolink) and never owned twice in one wave. Kept separate because v120_cards.py was being edited
by another card at the same time (hotspot).
Usage: python3 scripts/v130_mc_cards.py [--wave=N] [--only=key,key] [--md]   dry run (default: only the mc cards are listed)
       python3 scripts/v130_mc_cards.py --create --wave=N                     create ONE wave (orchestrator)
Order (at most 2 builders at a time): 62 mc1 | 63 mc2, mc3 | 64 mc4, mc5 | 65 mc6, mc7 | 66 mc8, mc9.
S5 (Ryzen measurement) and S6 (effibit01, needs Cheng's yes) are not factory cards.
"""
import builtins, importlib.util, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("v120", os.path.join(HERE, "v120_cards.py"))
v = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(v)
# v120's check() caps waves for its own list; the mc cards come after its last wave.
v.range = lambda a, b=None, *r: builtins.range(a, max(b, 70)) if b is not None and not r else builtins.range(a, b, *r) if b is not None else builtins.range(a)

P, MI, AN, LEARN, TNC, ACC, TR, TESTS1ST = v.P, v.MI, v.AN, v.LEARN, v.TNC, v.ACC, v.TR, v.TESTS1ST
DOC = ("docs/v1.3.0/mission-cards-design.md in the harness repo "
       "(~/fleet-workspaces/trellis-harness/docs/v1.3.0/mission-cards-design.md)")
MCB = ("Kheira v1.3.0 mission cards (Cheng 16 Dec: the overlord hands the minion whole cards, not a step script). Find code with "
       "Trail first (trail ask / callers / skeleton, as shell commands). Tests first. Add a Trail learning. No deploy.")
MCRULE = ("\n\nMISSION-CARD RULES (every mc card): the design is " + DOC + "; the sections named in step 1 are the contract. The STEPS "
          "PATH DOES NOT CHANGE: a mission with plan_style steps (the default) keeps byte-identical task bodies, and every existing "
          "runner, plan and chat test stays green with unchanged titles. Use the A9 queue (fleet/src/queue) and the chat approvals that "
          "exist; no new table, no new ledger event kind, no new fleet message kind. Test globs: mission and fleet run src/**/*.test.ts; "
          "aux-node runs flat src/*.test.ts. Import across packages by @trellis/<pkg>. Plain words in every text the owner sees.")
COMMON_MC = v.COMMON_TN[:-len(v.TNRULE)] + MCRULE
Q1 = "Cheng 16 Dec verbatim: 'Mission Card approval: Agree with your recommendation'"
SEQ = ("Cheng 16 Dec verbatim: 'In apprentice mode, the users will take a look and approve the sequent of execution. In operator mode, "
       "overlord agent decide like how you decide on what task go to who and what task get block. Use Kanban board.'")


def MC(**c):
    c.setdefault("brief", MCB)
    c.setdefault("common", COMMON_MC)
    return TNC(**c)


MC_CARDS = [
 MC(key="mc1", who="t3-claude", pts=3, wave=62, after=[],
  title="v1.3.0 mission cards S1: card type, validation, plain-text render and report parse (no behaviour change)",
  owns=[MI + "card/types.ts", MI + "card/validate.ts", MI + "card/render.ts", MI + "card/report.ts", MI + "card/card.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item MC1 (slice S1), design sections 2.2, 2.3, 2.4 and 8.6 'Change from 2.3'. New folder mission/src/card, used by "
         "the next cards; nothing calls it yet.",
         "types.ts: MissionCard exactly as 2.2 (card_version 1, card_id, mission_id, mission_name, card_no, cards, title, objective, "
         "apps with where attached_tab | canvas | either and owner_tab_rules, constraints, limits {wall_s, idle_s, soft_requests}, "
         "information {inputs, from_cards, skills_hint, learned, owner_notes}, gates {id, says, check page | answer | "
         "page_matches_answer | owner | judge, expect?, fields?, required}, returns, watch, mode, plan_approved) plus after: number[]. "
         "CardReport: card_id, status done | needs_info | blocked | failed | stopped, summary, result, gates {id, met yes | no | unsure, "
         "by runner | agent, evidence, claimed?}, question? {ask, choices?}, reason?, used?, stats?.",
         "validate.ts validateCard(x, ctx {apps, cardNo}) -> {ok, card} or {ok:false, error} in plain words: 1-4 gates, unique ids, a "
         "page gate has expect, an answer gate's fields are in returns, after names only earlier card numbers, apps only of the mission, "
         "a one-sentence objective, every {name} in the objective has an inputs value, limits default 600 / 150 / 30, watch must be "
         "null (watches stay on the steps path in v1.3.0).",
         "render.ts renderCard(card): the plain text sent ONCE (objective, app, where and tab rules, constraints, information, 'You are "
         "done when: G1 ..., G2 ...'), ending with the report rule: finish the reply with one fenced block tagged card-report holding the "
         "CardReport JSON (field names as the Hermes kanban_complete / kanban_block: status, summary, result, reason, question). "
         "report.ts parseCardReport(text): the LAST card-report block; unknown status or bad JSON -> {error}; the agent's met values are "
         "kept only as claimed (the runner decides).",
         TESTS1ST],
  test="card.test.ts: the 2.3 worked example validates and round-trips; six refusals with plain reasons; its render has every "
       "field and the report rule and is under 7,316 chars; parse: good, missing, broken, two blocks (last wins), needs_info",
  out="any runner, planner or overlord wiring (mc2-mc9); a card_report tool."),
 MC(key="mc2", who="t3-claude", pts=4, wave=63, after=["mc1"],
  title="v1.3.0 mission cards S2a: the minion runs body.card as ONE agent turn, checks the gates in code, ends in review",
  owns=[MI + "runner/card_loop.ts", MI + "runner/card_loop.test.ts", MI + "runner/run.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item MC2 (slice S2), design 2.4, 2.5 point 1, 2.6, 8.3 'Results ride the review lane'. Evidence 1.3: Changi steps 1-4 "
         "took 40 model requests and 488 s, 135 s of it gaps between steps; one goal in the page chat took 6 requests and 37 s.",
         "run.ts: a branch only. When the task body has a card that validateCard accepts, call runCard (new card_loop.ts); otherwise "
         "nothing changes (steps_meta -> runSteps, none -> turnTextFor). " + TR("trail skeleton aux/packages/mission/src/runner/run.ts",
                                                                                 "trail callers watchedTurn", "trail callers confirmDoneWhen"),
         "card_loop.ts runCard: ONE agent turn in the mission session (mission:<id>, R205) with renderCard plus fixedRuleLines; reuse "
         "watchedTurn (stop, steer, 150 s idle cut, heartbeat lines, wall cap = card.limits.wall_s), learnBegin / learnEnd around the "
         "turn, the pane origin policy. Chat lines: 'Card n of N on <machine>: <title>' at the start, the action lines as 'Card n · "
         "<action> -> ok' (reuse the step progress formatter), one end line with the gates (tick, cross, ?).",
         "At the report: parseCardReport, then the runner's check with ONE port.look (CHECK_CAP_MS): page gates by confirmDoneWhen and "
         "learned states, answer gates by field presence and kind against returns, page_matches_answer by the values on the page; a "
         "page it cannot read is unsure, never no. The runner writes met, by runner, evidence. A done claim with a required gate not yes, "
         "or a missing or broken report -> ONE rework turn in the same session ('Gate G1 is not met: the page shows ...; finish it or say "
         "why'). Then task.result with outcome review and the report JSON (with stats: model_requests, tool_calls, secs); failed is an "
         "honest result, also outcome review; blocked -> task.blocked with today's reasons. Still unmet after the rework -> task.blocked "
         "gate_unmet with the gate evidence (owner questions: next card).",
         TESTS1ST],
  test="card_loop.test.ts with a fake port: done in one turn ends review with runner gates; a page gate missing -> one rework -> met; "
       "still missing -> gate_unmet; broken report -> rework; failed result; steps_meta and plain tasks run exactly as before",
  out="needs_info, per-card Apprentice ask, owner questions, the sensitive-action proof (mc4); watches in a card; the overlord side."),
 MC(key="mc3", who="t3-claude", pts=5, wave=63, after=["mc1"],
  title="v1.3.0 mission cards S3a: the overlord planner writes cards when the mission's plan_style is cards",
  owns=[MI + "plan/cards_prompt.ts", MI + "plan/cards_prompt.test.ts", MI + "plan/turn.ts", MI + "store/store.ts",
        MI + "store/projection.ts", MI + "store/api.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item MC3 (slice S3), design 2.1 (cut rules), 2.2 (field rules), 8.3 'Storage, no schema change', 8.5 'Who gets which "
         "card'. " + SEQ,
         "plan_style on the mission record: steps (default) or cards, set by mission.create / mission.update and kept by the mission "
         "projection. If the mission_created / mission_updated payload in schema/v1/events.json is closed to a new field, stop and say "
         "so in the handoff. " + TR("trail callers planMission", "trail skeleton aux/packages/mission/src/store/store.ts"),
         "cards_prompt.ts: cardsPromptLines(ctx) with the 2.1 cut rules and 2.2 field rules; the planner picks the assignee of each card "
         "(minion:<id> of an online minion, or capability:<c>) and after = the earlier card numbers it needs; 1-3 cards; skills_hint "
         "only skills that passed on that machine (the source skillRuleLines uses); no watches. parseCardsReply(text, ctx) -> one plan row "
         "per card (step_no = card_no, instruction = title, assignee, app_origin, criterion_refs) carrying card and after; each card "
         "through validateCard.",
         "turn.ts (1,131 lines: only the branch goes here): planMission with plan_style cards uses the cards prompt and parse, with the "
         "same ONE repair turn carrying the plain error; steps is unchanged. store.ts / projection.ts: keep card and after in spec_json "
         "and return them on the task rows, so a mission_planned revision round-trips.",
         TESTS1ST],
  test="cards_prompt.test.ts: the worked example reply -> one card row with 3 gates, stored and read back equal; 2 cards with after "
       "[1]; a gate field missing from returns -> one repair turn; a watch -> refused; a steps mission gets today's prompt and rows",
  out="fan-out and tasks (mc5), the plan card text (mc6), the minion, a setup-page switch for plan_style (after S5)."),
 MC(key="mc4", who="t3-claude", pts=4, wave=64, after=["mc2"],
  title="v1.3.0 mission cards S2b: needs_info waits for the owner, Apprentice asks per card, sensitive actions always ask",
  owns=[MI + "runner/card_loop.ts", MI + "runner/card_loop.test.ts", MI + "runner/card_sensitive.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item MC4 (slice S2), " + Q1 + " (Apprentice approves each card once plus every sensitive action; the minion decides "
         "and waits). Design 2.4 needs_info row, 2.6 'Sensitive actions', 2.7 modes, 8.1, 8.4 point 3.",
         "Apprentice (mode advisor): before the card's turn ONE ask through askPaused (run_lifecycle.ts), the same ask the steps path "
         "uses, with the card's own words: Approve runs it; Change adds the owner's words to the card text; Skip ends it as status "
         "stopped 'skipped by the owner' (outcome review); Stop is BLOCK_OWNER_STOPPED as today. Operator and Supervisor: no card ask. "
         + TR("trail callers askPaused", "trail callers pausedQuestion"),
         "needs_info: Apprentice and Operator say the question as a progress line (payload field ask, text in the pausedQuestion shape so "
         "the R155 owner-question rule shows the mission blocked) and wait through askPaused; the answer goes into the same session as one "
         "steer and the agent carries on, and the gates are checked again at its next report. Supervisor: task.blocked needs_info with the "
         "question. A gate still unmet after the rework: Apprentice and Operator ask Retry / Accept / Stop; Supervisor keeps gate_unmet.",
         "Sensitive-action proof, the main safety item: card_sensitive.test.ts drives the real pane controller (@trellis/pane, "
         "confirmBatch in pane/src/controller/act.ts) and the app_op change path inside a card in Apprentice and Operator: a save, send, "
         "delete, buy or upload act asks first and does not run on deny. If any path skips the ask, do NOT fix pane or tools here: keep "
         "that test skipped with the reason and name the hole in the handoff.",
         TESTS1ST],
  test="card_loop.test.ts: Apprentice ask approve / change / skip / stop; needs_info answered by steer then done; Supervisor ends "
       "needs_info; card_sensitive.test.ts: every sensitive act asks in a card, deny stops it",
  out="the overlord's mirror of the ask (mc8), pane or tools fixes, the steps path's asks."),
 MC(key="mc5", who="t3-claude", pts=4, wave=64, after=["mc3"],
  title="v1.3.0 mission cards S3b: mission start makes one queue task per card, chained by after and by machine",
  owns=[MI + "plan/fanout.ts", MI + "plan/fanout_cards.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item MC5 (slice S3), " + SEQ + " Design 8.2 (the board is the A9 queue), 8.3, ADR-v130-02.",
         "missionStart for plan_style cards: one tasks.create per card in card order: idempotency key <mission_id>/c<n> (rerun "
         "<mission_id>/r<run>/c<n>), title = card title, assignee, mission_id, app, body {mission_id, card with mode and plan_approved "
         "from trustOf as today, instruction = title}, parents = the task ids of its after cards plus the previous card on the SAME "
         "machine. Add parents to TasksPort.create (FleetTasks.create in fleet/src/queue/api.ts already takes them; links.ts puts a card "
         "with open parents in todo). Step-to-task links as today; a clean-up goes last per machine after that machine's last card.",
         "Version gate: send cards only when every minion a card can go to says aux 1.3.0 or newer (find the version in fleet.status or "
         "hello with trail; reuse versionOlder); otherwise one chat line '<machine> runs Kheira <v>, so this mission runs as steps' and the "
         "steps fan-out. " + TR("trail callers missionStart", "trail callers versionOlder"),
         TESTS1ST],
  test="fanout_cards.test.ts: 2 cards on 2 machines with after [1] -> c1 ready, c2 todo with parent c1; 2 cards on one machine are "
       "chained; rerun keys; start twice -> same ids; old minion -> steps and the line; a steps mission -> deepEqual to today's bodies",
  out="the plan card text and the start rule (mc6), the gate check (mc7), the minion."),
 MC(key="mc6", who="t3-agy", pts=3, wave=65, after=["mc5"],
  title="v1.3.0 mission cards: Apprentice approves the card sequence once in the mission chat; Operator starts at once",
  owns=[MI + "plan/plan_words.ts", MI + "assist/approvals.ts", MI + "assist/r147_plan_detail.test.ts", AN + "overlord_plan.ts",
        AN + "overlord_web.ts", AN + "r112c_plan_approval.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: item MC6 (sequence approval), " + SEQ + " Design 8.4 and 8.5.",
         "formatPlanDetail (plan_words.ts): when the rows carry a card, the header is 'Plan for <name> (N cards, in this order):' and "
         "each card is 'n. <machine> · <app> · <title>' plus ' · waits for card k' when it has after, and a second line 'Done when: "
         "<gate says joined by ; >'; machines named through the machines map as today. Steps rows unchanged.",
         "The plan card stays the same message (postPlan, Approve / Change / Cancel, setPlanHandler in overlord_plan.ts): Approve -> "
         "missionStart with plan_approved; Change -> re-plan with the owner's words; Cancel -> archive. No page change: the card text is "
         "its summary. " + TR("trail callers askPlanApproval", "trail callers formatPlanDetail"),
         "Start rule for a cards mission: askPlanApproval and startMission ask only when the mission's effective mode is advisor "
         "(Apprentice); Operator and Supervisor start at once and say 'Running N cards:' with the same lines (sayPlan). Steps missions keep "
         "today's rule.",
         TESTS1ST],
  test="the 2-card plan renders exactly the design 8.4 lines; approve starts, change re-plans, cancel archives; an Operator cards "
       "mission starts with no plan card; steps missions unchanged in every mode",
  out="a drag-to-reorder editor, the card ask on the minion (mc4), the board (mc9)."),
 MC(key="mc7", who="t3-claude", pts=5, wave=65, after=["mc5", "mc4"],
  title="v1.3.0 mission cards S4a: the overlord accepts a card on runner-checked gates, re-sends once, passes results on",
  owns=[MI + "card/accept.ts", MI + "card/accept.test.ts", f"{P}/fleet/src/dispatch/send.ts", f"{P}/fleet/src/dispatch/index.ts",
        f"{P}/fleet/src/dispatch/send.test.ts", AN + "missions.ts", AN + "fleet.ts", LEARN],
  accept=ACC("mission", "fleet", "aux-node"),
  steps=["Why: item MC7 (slice S4), design 2.5 point 2, 8.3 'Results ride the review lane' and 'from_cards is filled at send time'. "
         "The queue already has the Hermes review lane: review -> accepted | returned | done, done promotes the children "
         "(fleet/src/queue/projection.ts ~L360-376).",
         "accept.ts acceptCard(card, report, tries) -> accept | return | ask | block, with the failed gates and one plain line: accept when "
         "every required gate is yes by runner with evidence and the answer fields match returns (status failed is accepted as an honest "
         "no; the judge decides); first miss -> return; second miss -> ask (Apprentice, Operator) or block gate_unmet (Supervisor).",
         "Wire it (missions.ts) on a card task's task_result with outcome review: accept -> task_result accepted then done; return -> "
         "task_result returned and re-issue (assign op) with information.owner_notes 'last try: G1 not met: <evidence>'; ask -> the "
         "R155 owner question in that mission's chat (Retry / Accept / Stop); block -> task_blocked gate_unmet. Once per task and run, "
         "also on catch-up after a restart. " + TR("trail callers consumeTaskEvent", "trail callers promoteChildren"),
         "send.ts / index.ts: an optional bodyFor(task) hook (default: today's body). fleet.ts fills card.information.from_cards from "
         "the parents' accepted results ('c1.<field>') right before task.assign; nothing is written to the queue.",
         TESTS1ST],
  test="accept -> done, the child goes ready and its assign carries from_cards {c1.callsign: QFA2}; a failed gate -> returned and "
       "re-sent with the note; second miss in Supervisor -> gate_unmet; a replayed review acts once; send without bodyFor is unchanged",
  out="the mirror of card asks (mc8), the board view (mc9), the mission judge."),
 MC(key="mc8", who="t3-claude", pts=4, wave=66, after=["mc7", "mc6"],
  title="v1.3.0 mission cards S4b: card questions show in that mission's chat only; the answer goes back to the minion",
  owns=[AN + "fleet.ts", AN + "card_mirror.test.ts", MI + "assist/approvals.ts", MI + "assist/r194_no_cross_talk.test.ts", LEARN],
  accept=ACC("aux-node", "mission"),
  steps=["Why: item MC8 (slice S4), " + Q1 + ": the minion decides and waits; the overlord's chat of that mission shows the same "
         "question with buttons that send the answer back. Design 2.7, 8.1; owner rule R194 (no cross talk), Cheng 11 Dec (approvals "
         "decided on the minion).",
         "Reuse the forward that exists: the minion's chatApprovals.subscribe -> fleet.send terminal.out with minion_approval (fleet.ts "
         "~L527-534) and the overlord's notice with node (~L344-361; the decision goes back through the canvas approvals route by request "
         "id). Make the mc4 card asks (the per-card ask and needs_info, with mission_id, choices approve / change / skip / deny and the "
         "question) ride it: the overlord shows them only in that mission's chat, with the choices; Change carries the owner's words. "
         + TR("trail callers minion_approval", "trail callers runApprovals"),
         "If the run asks never reach subscribe (they are run approvals, not pane notices), add the notice where approvals.ts lists the "
         "run approvals. The minion stays the one that decides: a lost link approves nothing.",
         TESTS1ST],
  test="card_mirror.test.ts + r194: a card ask shows once in its mission's overlord chat with 4 choices, never in General, the machine "
       "chat or another mission; approve from the overlord continues the run; the change words arrive; link down -> nothing approved",
  out="the page's drawing of choices (already there for step asks), the board (mc9)."),
 MC(key="mc9", who="t3-agy", pts=3, wave=66, after=["mc7"],
  title="v1.3.0 mission cards: the mission board shows each card, its machine, its gates and what it waits for",
  owns=[MI + "kanban/project.ts", MI + "kanban/project.test.ts", f"{P}/mission/static/kanban.mjs", f"{P}/mission/static/kanban.test.mjs",
        MI + "ui/kanban.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item MC9 (operator board), " + SEQ + " Design 8.2 (the board Kheira already has), 8.5 'The board shows it'.",
         "project.ts: a card task's KanbanCard gets card_no, cards, gates [{id, says, met?}] (met from the report in the result) and "
         "waits_for (the card numbers of open parents); other tasks unchanged; the column map is unchanged (review and returned are "
         "already Needs you). " + TR("trail skeleton aux/packages/mission/src/kanban/project.ts", "trail callers mountKanban"),
         "kanban.mjs: a card shows 'Card n of N', the machine, the app, one chip per gate (tick, cross, ?) and 'waits for card k' while "
         "in To do; textContent only. kanban.test.mjs runs through the new bridge ui/kanban.static.test.ts.",
         TESTS1ST],
  test="project + kanban tests: a 2-card mission shows c1 In progress and c2 To do waiting for card 1; after accept c2 is Assigned; "
       "gate chips show met; non-card tasks look as today",
  out="drag and drop on the board, the plan columns in operate-panes.mjs, the Hermes dashboard."),
]

v.CARDS += MC_CARDS
v.UI_KEYS.add("mc9")
if not any(a.startswith(("--only=", "--wave=")) for a in v.sys_argv0):
    v.sys_argv0.append("--only=" + ",".join(c["key"] for c in MC_CARDS))

if __name__ == "__main__":
    v.main()
