# Tasks 009, sprints 9 and 10: mission core (each task = one factory card; builder per card: t3-claude, except T103, T105, T109, T110, T113, T115 on t3-agy; owner 2026-11-23 "spread the load mostly to claude and some to agy")

Points are PRD points; every story is taken whole (no slicing). Core lines are first-party non-test Go lines in
trellisd (estimate / hard cap = estimate plus 25 percent). Totals come from `../scripts/s9_mission_cards.py --totals`
(harness workspace); do not edit them by hand. Card bodies: `s9_mission_cards.py --show <id>`. The script is a
dry-run draft (`--dry`); `--create --wave <w> --topic <t>` exists but no card is created by this plan.
God's Eye View is the e2e test app only; `check()` refuses any card that names it (Cheng 2026-11-23: "Trellis need
to be adaptive to all type of apps and missions").

## Sprint 9, wave 0 (orchestrator, on main before any card)
- [ ] O9a Fleet kinds in `schema/v1/fleet/kinds.json` and the embedded copy: `task.assign`, `task.cancel` (O2M X),
  `task.claim`, `task.progress`, `task.result`, `task.blocked` (M2O X, durable EVT), `log.tail` (O2M req X); natsx
  permissions for them. Payloads from design section 4. `ledger.batch`/`ledger.ack` payload schemas (C).
- [ ] O9b Event payload schemas in `schema/v1/events.json`: `mission_created`, `mission_planned`,
  `mission_state_change` (overlord aux); optional `mission_id`, `task_id` on `pane_action`; `task_*` kinds exist
  (`core/internal/events/events.go`). Design 3.5 gets `missions` and `mission_tasks` rows.
- [ ] O9c Aux API entries in `schema/v1/aux-api.json` (`implemented: false`): `fleet.tasks.*`, `mission.create`,
  `mission.plan`, `mission.plan_edit`, `mission.start`; `scripts/api_compat.py` passes.
- [ ] O9d Aux skeletons: packages `@trellis/fleet` (`src/queue`, `src/minion`, `src/dispatch`) and `@trellis/mission`
  (`src/`, `static/index.html` that already loads `board.mjs`), both with `test` scripts; lockfile updated; hooks
  `startFleet(ctx)`, `startMissions(ctx)` in `aux-node/src/main.ts`; `mountMissionRoutes(server)` in the canvas server.
- [ ] O9e Core: the `/mission/` prefix in the front-door route list next to `/canvas/` (empty handler, T114 fills it).
- [ ] O9f Test app: the e2e009 app origin is env only (`TRELLIS_E2E_APP_ORIGIN`); for the run the orchestrator
  uses the local God's Eye View install (LXD `trellis-gev`, `http://10.33.93.72:4173/`,
  github.com/bilawalsidhu/gods-eye-view @d9d79eb) and a suite-only Cedar permit for that host and port.

## Sprint 9, wave 1 (parallel, disjoint files: ledger push, work queue, mission store, logs)
- [ ] T098 [claude] 5 pts, ~250 core lines: minion ledger push and overlord verify/ack, resume after outage,
  secret payloads withheld, sync lag in fleet.status (E13-S01 5)
- [ ] T099 [claude] 8 pts: A9 work queue store in fleet.db with idempotency, parent gating, rebuild from ledger
  (E31-S01 8)
- [ ] T100 [claude] 3 pts: A8 minion intake, claim with lease renewal, progress/result/blocked, `onTask` hook
  (E31-S02 3)
- [ ] T101 [claude] 2 pts: A9 dispatch: named and simple capability match, reclaim, failure breaker (E31-S02 2)
- [ ] T102 [claude] 5 pts: mission store, `mission.create`, mission state machine as projection (E36-S01 5)
- [ ] T103 [agy] 3 pts: structured logs, log lint, `trellis logs --on <minion>` (E18-S06 3)

## Sprint 9, wave 2
- [ ] T104 [claude] 8 pts: mission planner: `mission.plan`, overlord planning turn, editable plan, fan-out into E31
  tasks, caps → blocked (E36-S02 8)
- [ ] T105 [agy] 3 pts: `/mission/` shell: create in plain words plus fields, plan review and edit, start
  (E36-S01 3)

## Sprint 9, wave 3
- [ ] T106 [claude] 0 pts: aux-node wiring for sprint 9 and implemented flags

## After sprint 9 (orchestrator)
- [ ] O9g e2e009 scenarios 1 and 2 by hand on the LXD topology (create, plan, tasks reach both minions); sprint 4
  to 8 suites stay green.

## Sprint 10, wave 0 (orchestrator)
- [ ] O10a Payload schemas `mission_finding`, `mission_goal_judgement`, `mission_goal_confirmed`,
  `mission_goal_overridden`; `notifications.mission_id`; aux API entries `mission.finding`, board, alert and judge
  routes (`implemented: false`); board API JSON shapes written into this file before wave 1.

## Sprint 10, wave 1 (parallel: execution, findings, board, alerts)
- [ ] T107 [claude] 8 pts: minion mission runner: pane on the task's `app_origin`, agent with pane tools,
  progress and result, failures → blocked (E36-S03 8)
- [ ] T108 [claude] 5 pts: `mission.finding` tool (evidence as blob refs) and the overlord consumer driving mission
  state (E36-S03 5)
- [ ] T109 [agy] 5 pts: board projection and API with SSE stream (E36-S04 5)
- [ ] T110 [agy] 5 pts: alert engine: interest match, goal at risk, blocked task, dedupe, mute (E36-S05 5)

## Sprint 10, wave 2
- [ ] T111 [claude] 3 pts: alert actions: approve via the sprint-8 approval, redirect = cancel and re-issue, ask =
  follow-up task (E36-S05 3)
- [ ] T112 [claude] 5 pts: goal judgement turn, owner confirm or override, done or failed (E36-S06 5)
- [ ] T113 [agy] 5 pts: mission page part 2: board, timeline, alerts, judgement, Canvas tab (E36-S04 3, E36-S09 2)
- [ ] T114 [claude] 3 pts, ~40 core lines: `/mission/` on the :4443 front door, `/` → `/mission/`, offline minion
  degraded (E36-S09 3)

## Sprint 10, wave 3
- [ ] T115 [agy] 0 pts: aux-node wiring for sprint 10, `[mission] apps`, implemented flags
- [ ] T116 [claude] 0 pts: e2e009 suite with `--dry`, `docs/e2e009.md`

## After sprint 10 (orchestrator)
- [ ] O10b Run e2e009 privileged: LXD overlord as root, 2 LXD minions, test app from O9f, host as owner device;
  write `docs/e2e009-linux.txt` and the Result section of `spec.md`; sprint 4 to 8 suites stay green.
- [ ] O10c Owner runs one live mission from `/mission/` and says yes or no.

## Totals (from `s9_mission_cards.py --totals`)

| Card | Sprint | Wave | Builder | Points | Stories | Core lines (est / cap) |
|---|---|---|---|---|---|---|
| T098 | 9 | 9.1 | t3-claude | 5 | E13-S01 5 | 250 / 310 |
| T099 | 9 | 9.1 | t3-claude | 8 | E31-S01 8 | 0 / 0 |
| T100 | 9 | 9.1 | t3-claude | 3 | E31-S02 3 | 0 / 0 |
| T101 | 9 | 9.1 | t3-claude | 2 | E31-S02 2 | 0 / 0 |
| T102 | 9 | 9.1 | t3-claude | 5 | E36-S01 5 | 0 / 0 |
| T103 | 9 | 9.1 | t3-agy | 3 | E18-S06 3 | 0 / 0 |
| T104 | 9 | 9.2 | t3-claude | 8 | E36-S02 8 | 0 / 0 |
| T105 | 9 | 9.2 | t3-agy | 3 | E36-S01 3 | 0 / 0 |
| T106 | 9 | 9.3 | t3-claude | 0 | wiring | 0 / 0 |
| T107 | 10 | 10.1 | t3-claude | 8 | E36-S03 8 | 0 / 0 |
| T108 | 10 | 10.1 | t3-claude | 5 | E36-S03 5 | 0 / 0 |
| T109 | 10 | 10.1 | t3-agy | 5 | E36-S04 5 | 0 / 0 |
| T110 | 10 | 10.1 | t3-agy | 5 | E36-S05 5 | 0 / 0 |
| T111 | 10 | 10.2 | t3-claude | 3 | E36-S05 3 | 0 / 0 |
| T112 | 10 | 10.2 | t3-claude | 5 | E36-S06 5 | 0 / 0 |
| T113 | 10 | 10.2 | t3-agy | 5 | E36-S04 3, E36-S09 2 | 0 / 0 |
| T114 | 10 | 10.2 | t3-claude | 3 | E36-S09 3 | 40 / 50 |
| T115 | 10 | 10.3 | t3-agy | 0 | wiring | 0 / 0 |
| T116 | 10 | 10.3 | t3-claude | 0 | acceptance suite | 0 / 0 |
| wave 9.0 (orchestrator) | 9 | 9.0 | orchestrator | 0 | contracts | 40 / 40 |
| wave 10.0 (orchestrator) | 10 | 10.0 | orchestrator | 0 | contracts | 10 / 10 |
| **Total** | | | | **76** | | **340 / 410** |

| Story | PRD points | Sprint |
|---|---|---|
| E31-S01 | 8 | 9 |
| E31-S02 | 5 | 9 |
| E13-S01 | 5 | 9 |
| E18-S06 | 3 | 9 |
| E36-S01 | 8 | 9 |
| E36-S02 | 8 | 9 |
| E36-S03 | 13 | 10 |
| E36-S04 | 8 | 10 |
| E36-S05 | 8 | 10 |
| E36-S06 | 5 | 10 |
| E36-S09 | 5 | 10 |
| **Total** | **76** | |

- sprint 9: 9 cards, 37 points
- sprint 10: 10 cards, 39 points
- wave 9.1: 6 cards (T098, T099, T100, T101, T102, T103), 26 points, 250 core lines
- wave 9.2: 2 cards (T104, T105), 11 points, 0 core lines
- wave 9.3: 1 cards (T106), 0 points, 0 core lines
- wave 10.1: 4 cards (T107, T108, T109, T110), 23 points, 0 core lines
- wave 10.2: 4 cards (T111, T112, T113, T114), 16 points, 40 core lines
- wave 10.3: 2 cards (T115, T116), 0 points, 0 core lines
- builders: 6 of 19 cards on t3-agy (T103, T105, T109, T110, T113, T115), share 0.32
- core: estimate 340 (caps 410), at the sprint-6 overrun x1.8 612; headroom after the sprint-8 estimate 2602
