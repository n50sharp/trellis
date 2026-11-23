# Plan 009: Missions — the main Trellis system (E36), mission core in sprints 9 and 10

Why: Cheng, 2026-11-23 (Trellis topic): the harness is "built like a dashboard, not a operational usage"; the
mission view is what the owner opens first. Sequencing (Cheng, same day): "Straight after this sprint: the mission
core in sprints 9-10, then the Windows minion and the rest." So the mission core comes right after sprint 8, before
the rest of M2. Lean (Cheng: "ignore all the risk at this point, too much safeguards"): no new safety gate,
co-signature or approval step beyond what sprint 8 builds. Apps (Cheng: "the god eye view is an example, it not the
final product. Trellis need to be adaptive to all type of apps and missions"): God's Eye View is the e2e test app
only; a mission task carries an app origin as data. Spec: `spec.md`; cards: `tasks.md` and
`../../scripts/s9_mission_cards.py` (dry-run). E36 numbers are ChiefEngineer estimates, not yet dev3-calibrated.

## Size
Sprints 9 and 10 = **76 points, 19 cards** (6 on t3-agy, share 0.32): 55 E36 points plus 21 points of fleet work
pulled forward from old sprint 9. Core line estimate 340 (caps 410); headroom about 2,600 after sprint 8.

| Sprint | Theme | Stories | Pts |
|---|---|---|---|
| 9 | Mission core I: queue and push on 2 Linux minions, create in plain words, overlord plans, fan-out | E31-S01, E31-S02, E13-S01, E18-S06; E36-S01, E36-S02 | 37 |
| 10 | Mission core II: minion runs its task in a pane, findings and evidence, live board, alerts, goal judgement, `/mission/` home; e2e009 | E36-S03, S04, S05, S06, S09 | 39 |
| 13 | (with the dashboard) support tab: old screens under the mission home | E36-S08 | 5 |
| later R2 | report, pause/resume, evidence replay | E36-S07, S10, S11 | 15 |
| R3 | templates, redistribution, fleet-memory mining, CLI | E36-S12..S15 | 21 |

Release labels (PRD v0.6.1): E36-S01..S06, S08, S09 are **MVP** (60 points); S07, S10, S11 stay R2; S12..S15 R3.

## What moves from the fleet work, exactly
- **Into sprint 9:** E31-S01 (task store, 8), E31-S02 (claim, lease, breaker, 5), E13-S01 (ledger push, 5),
  E18-S06 (structured logs and `trellis logs --on <minion>`, 3) = 21 points. E18-S02 (heartbeat) landed in sprint 6
  and is reused for minion health on the board.
- **Stay in the fleet sprint (new sprint 11):** E13-S02, E13-S03 (fleet memory propose and pull), E14-S01, E14-S02
  (risk ladder, T1 change), E21-S01 (T1 gate), E10-S02..S04 (rules form, publish, rollback), E18-S01 (traces),
  E18-S07 (telemetry buffer) = 49 points.
- Assignment by load with explanation (E31-S04) stays R2; sprint 9 does named minion and a simple first-free
  capability match only.

## Order after sprint 10 (plan 006)
Sprint 11 fleet work and memory (rest of old 9, 49), sprint 12 Windows service and Windows overlord (old 10, 51),
sprint 13 dashboard and the M2 exit test (old 11, 51 plus E36-S08 5). The 3-machine owner demo with ryzen as a
minion waits for sprint 12, because ryzen is Windows.

## Shape of each sprint
- Wave 0 (orchestrator): contracts (fleet kinds `task.*`, `log.tail`; `mission_*` payload schemas; aux API entries;
  `/mission/` route prefix; package skeletons `@trellis/fleet`, `@trellis/mission`). Details in `tasks.md`.
- Waves 1-2 (builders): sprint 9 queue, push, mission store, planner, `/mission/` shell; sprint 10 runner, findings,
  board, alerts, judgement, page, home route.
- Wave 3: wiring; sprint 10 adds the e2e009 suite.

## Mission home before E17
E17 (dashboard shell) lands in sprint 13. Until then the mission home is a minimal shell built on the sprint-8
`/canvas/` page: same overlord aux canvas server, same :4443 front door and owner-only WhoIs check, served at
`/mission/` with a Canvas tab; `/` redirects to `/mission/` (E36-S09). In sprint 13 E17 adopts it and the old
screens go under the support tab (E36-S08).

## Exit test (sprints 9-10)
Suite `e2e009`: 1 Linux overlord and 2 Linux minions in LXD, as e2e008; owner device is the host. The test app is
the local God's Eye View install the orchestrator made: LXD container `trellis-gev`, `http://10.33.93.72:4173/`
(github.com/bilawalsidhu/gods-eye-view @d9d79eb), passed to the suite as `TRELLIS_E2E_APP_ORIGIN`, never in code.
Scenarios 1-6 of `spec.md`. Sprint 4 to 8 suites stay green.

## Owner decisions (answered 2026-11-23, Cheng: recommended defaults)
- **D1.** Mission view is home: `/mission/` is the default route.
- **D2.** The overlord plans on its own within the stated constraints; the plan is editable before fan-out; the
  owner presses Start. No co-signature for egress or secrets missions (dropped for now).
- **D3.** The existing E20 caps apply to planning and judging turns; a cap hit makes the mission `blocked`.
- **D4.** God's Eye View is the e2e009 test app (local install above), not a product dependency.

## Risks (named only, no new gates)
- Mission state split across queue, ledger and board: the ledger is the only writer; the board is a projection.
- A goal judgement can over-claim: `done` needs the owner's confirm or override (already in S06, not a new gate).
- Two new aux packages in one sprint: wave 0 makes the skeletons so wave-1 cards stay on disjoint files.
- The "change code to meet the mission" ask (Cheng 2026-11-23) is not in this plan; it follows in a child task.

## Carried
- e2e008 must pass on main before sprint 9 wave 1.
- The pane slice (spec 008) is used as is; missions add only `mission_id`/`task_id` on `pane_action`.
