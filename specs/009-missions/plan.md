# Plan 009: Missions — the main Trellis system (E36), mission core in sprints 9 and 10

Why: Cheng, 2026-11-23 (Trellis topic): the harness is "built like a dashboard, not a operational usage"; the
mission view is what the owner opens first. Sequencing (Cheng, same day): "Straight after this sprint: the mission
core in sprints 9-10, then the Windows minion and the rest." So the mission core comes right after sprint 8, before
the rest of M2. Apps, canvas and code change (Cheng, same day): "the god eye view is an example, it not the final
product. Trellis need to be adaptive to all type of apps and missions. That why i asked for a canvas and the ability
to change code to meet the mission." So missions are **app-agnostic** (every task names an app record, web or desktop,
on the App Canvas; God's Eye View is only the first example and the e2e test app) and a mission can **change code to
meet it** through E14 (E36-S16, S17). Lean (Cheng: "ignore all the risk at this point, too much safeguards"): no new
safety gate, co-signature or approval step beyond what sprint 8 and E14 already build. Spec: `spec.md`; cards:
`tasks.md` and `../../scripts/s9_mission_cards.py` (dry-run). E36 numbers are ChiefEngineer estimates, not yet
dev3-calibrated.

## Size
Sprints 9 and 10 = **81 points, 18 cards** (sprint 9: 9 cards, 37; sprint 10: 9 cards, 44; 2 low-risk UI cards on t3-agy, T105 and T113, share 0.11; Cheng 2026-11-23 "too much work to agy"): 60 E36 points plus 21 points of fleet work
pulled forward from old sprint 9. Core line estimate 340 (caps 410); headroom about 2,600 after sprint 8. Sprint 11
carries the fleet/memory tail with the existing T1 block (**49 points**, unchanged) plus the mission change slice
**(11 points**: E36-S16 3, E36-S17 5, E16-S07 3) = 60; E16-S08 (virtual desktop) adds 8 R2 points inside sprint 10
as an E16 card.

| Sprint | Theme | Stories | Pts |
|---|---|---|---|
| 9 | Mission core I: queue and push on 2 Linux minions, create in plain words, overlord plans, fan-out | E31-S01, E31-S02, E13-S01, E18-S06; E36-S01, E36-S02 | 37 |
| 10 | Mission core II: minion runs its task in an app on the canvas (web pane + E16-S08 desktop), findings and evidence, live board, alerts, goal judgement, `/mission/` home; e2e009 | E36-S03, S04, S05, S06, S09 (+ E16-S08 as an E16 card, 8) | 44 (+8) |
| 11 | The whole T1 + change block: fleet/memory tail (unchanged) plus the mission adapts the system (capability gap proposal, one approve card, app drivers as skills) | tail E13-S02, S03, E14-S01, S02, E21-S01, E10-S02..S04, E18-S01, S07; change E36-S16, E36-S17, E16-S07 | 49 + 11 = 60 |
| 13 | (with the dashboard) support tab: old screens under the mission home | E36-S08 | 5 |
| later R2 | report, pause/resume, evidence replay | E36-S07, S10, S11 | 15 |
| R3 | templates, redistribution, fleet-memory mining, CLI | E36-S12..S15 | 21 |

Release labels (PRD v0.6.2): E36-S01..S06, S08, S09, S16, S17 are **MVP** (68 points); S07, S10, S11 stay R2; S12..S15
R3. E16-S07 and E16-S08 moved R3 → R2 (points unchanged).

## The mission adapts the system (change code to meet the mission; Cheng 2026-11-23)
Mission core makes a minion that cannot do a step stop cleanly: the task ends `blocked` with typed `capability_gap`
and the need in plain words (T107), the board and alerts show it. Closing the gap is E36-S16 and S17, in sprint 11,
sitting on E14's existing machinery — no new safeguard:
1. **Detect (E36-S16).** A gap comes from planning (no minion can do a step) or from a task blocked reason
   `capability_gap`. The overlord records it (`mission_capability_gap`) and asks one agent (the minion that hit it,
   else the overlord) to build the change: a T1 skill — app-driver skill (E16-S07), learned read op (E16-S20), prompt,
   in-schema config — via E14-S02 with the E21-S01 gate; a T2 adapter/parser/watcher/new tool/aux module via
   E14-S03/S04 once they land. The proposal carries `mission_id`; the waiting task stays `blocked` reason
   `needs_change`.
2. **Approve (E36-S17).** The owner sees one card in the mission view — "To do this I need to add X; approve?" —
   with what it adds in plain words, the tier, the diff summary and the gate result. Approve is the E14 approval
   record, nothing extra (Cheng: "too much safeguards").
3. **Roll out and continue (E36-S17).** On approve, the minions on that mission adopt the change (pull), the blocked
   task is re-issued and the mission continues. Fleet-wide adoption stays the normal E14-S06/S07 path. A
   `mission_change` event is recorded and appears in the mission report (E36-S07).

**What this pulls earlier, and what stays:** the T1 machinery stays where the parent plan already put it — E14-S01
(risk ladder), E21-S01 (T1 gate) and E14-S02 (T1 proposal) all ride the fleet tail (sprint 11). The change slice adds
E36-S16, E36-S17 and E16-S07 (app drivers as skills, R3 → R2) to that same sprint, so the mission's ability to
self-service a missing capability is one release with the T1 path it needs — no story is pulled into sprints 9-10.
T2 code changes (E14-S03, S04, S05, S06, S07, S08) stay R2 — a mission can carry a T2 change once the overlord's E14
intake exists (owner decision D5), but the fleet-wide staged rollout of aux code is not pulled in.

## What moves from the fleet work, exactly
- **Into sprint 9:** E31-S01 (task store, 8), E31-S02 (claim, lease, breaker, 5), E13-S01 (ledger push, 5),
  E18-S06 (structured logs and `trellis logs --on <minion>`, 3) = 21 points. E18-S02 (heartbeat) landed in sprint 6
  and is reused for minion health on the board.
- **Into sprint 11 (mission change slice, new):** E36-S16 (capability gap → proposal, 3), E36-S17 (one approve card,
  5), E16-S07 (app drivers as skills, 3, R3 → R2) = 11 points.
- **Stay in the fleet sprint (new sprint 11 tail, unchanged at 49):** E13-S02, E13-S03 (fleet memory propose and
  pull), E14-S01 (risk ladder), E14-S02 (T1 change), E21-S01 (T1 gate), E10-S02..S04 (rules form, publish, rollback),
  E18-S01 (traces), E18-S07 (telemetry buffer) = 49 points. Sprint 11 total = 49 + 11 = 60.
- Assignment by load with explanation (E31-S04) stays R2; sprint 9 does named minion and a simple first-free
  capability match only.

## Layout: kanban + chat (Cheng 2026-11-23)
"For the overlord (full page) a kanban boards to track the tasks assigned, a chat board below the kanban board. For the side panel overlord, show only the current assigned tasks status and chat board. For the minion only have side panel showing the assigned tasks to him and a chat board."
- **Overlord full page** `/mission/<id>`: the mission's task kanban (To do, Assigned, In progress, Needs you, Done)
  with the mission chat below it.
- **Overlord side panel** (beside the canvas): the current tasks and their status, plus chat.
- **Minion**: side panel only — its own tasks, plus the chat filtered to it. No minion full page; the overlord
  serves it through the front door.
- **Chat is the main interaction**: one conversation per mission between the owner, the overlord agent and the
  minions. Instructions, reports, findings, alerts, approvals and the goal judgement are typed chat messages with
  buttons; no separate alert or approval panel. It reuses what exists: a projection of `steer`/`follow_up` (E28),
  `task_*` over the fleet channel (E31/E12), `mission_finding`, `approval_*` and the `notifications` row (E29),
  `mission_goal_judgement`, all in the ledger; new are only `mission_msg` (free text) and the fleet kind
  `task.steer` (owner text to a minion's running task, applied as the E28 steer).
- **Canvas still one click away**: a task card, a minion name or a task ref in chat opens that minion's app on the
  canvas.
- **Cards**: sprint 10 UI is three cards — T109 kanban plus the tab shell and registry (7), T110 chat with alerts and
  approvals as buttons (8, old T110 alert engine + T111 alert actions), T113 chat view and the tabbed side panels with
  Live and Findings (8, t3-agy). 18 cards.
- **Tabs (Cheng 2026-11-23):** the main page and both side panels have tabs from a small registry, first tab the mission view, so later features add tabs without touching the shell (E36-S04 8 → 13; sprint 10 39 → 44).

## Canvas and the virtual desktop
The mission view shows every working minion's app live on the canvas, whatever the app is (web pane via spec 008,
or the E16-S08 virtual desktop for non-web/desktop), the same viewer, overlay and timeline. **Recommendation: move
E16-S08 (R3 → R2) into sprint 10** so missions reach a non-web app in the same release as the mission runner — the
canvas stays "one viewer, two sources", which is exactly the "adaptive to all types of apps" Cheng asked for. e2e009
scenario 3 then runs round-trip on both a web pane and a desktop source (`TRELLIS_E2E_APP_ORIGIN` /
`TRELLIS_E2E_APP_CMD`). This adds 8 R2 points to sprint 10 as an E16 card (mission cards at 44).

## Order after sprint 10 (plan 006)
Sprint 11 = fleet work and memory tail (49, unchanged) plus the mission change slice (11, new) = 60; sprint 12
Windows service and Windows overlord (old 10, 51); sprint 13 dashboard and the M2 exit test (old 11, 51 plus E36-S08
5). The 3-machine owner demo with ryzen as a minion waits for sprint 12, because ryzen is Windows.

## Shape of each sprint
- Wave 0 (orchestrator): contracts (fleet kinds `task.*`, `log.tail`; `mission_*` payload schemas; aux API entries;
  `/mission/` route prefix; package skeletons `@trellis/fleet`, `@trellis/mission`). Details in `tasks.md`.
- Waves 1-2 (builders): sprint 9 queue, push, mission store, planner, `/mission/` full page frame; sprint 10 runner,
  findings, kanban, chat (alerts and approvals as buttons), judgement, side panels, home route.
- Wave 3: wiring; sprint 10 adds the e2e009 suite.

## Mission home before E17
E17 (dashboard shell) lands in sprint 13. Until then the mission home is a minimal shell built on the sprint-8
`/canvas/` page: same overlord aux canvas server, same :4443 front door and owner-only WhoIs check, served at
`/mission/` (kanban above chat) with a Canvas tab and the side panel in the canvas slot; `/` redirects to `/mission/` (E36-S09). In sprint 13 E17 adopts it and the old
screens go under the support tab (E36-S08).

## Exit test (sprints 9-10)
Suite `e2e009`: 1 Linux overlord and 2 Linux minions in LXD, as e2e008; owner device is the host. The test apps come
from env — `TRELLIS_E2E_APP_ORIGIN` for a web pane (the orchestrator's local God's Eye View install,
`http://10.33.93.72:4173/`, github.com/bilawalsidhu/gods-eye-view @d9d79eb, never in code) and `TRELLIS_E2E_APP_CMD`
for a desktop source on the E16-S08 virtual desktop. Scenarios 1-8 of `spec.md`. Sprint 4 to 8 suites stay green.

## Owner decisions (answered 2026-11-23, Cheng: recommended defaults)
- **D1.** Mission view is home: `/mission/` is the default route.
- **D2.** The overlord plans on its own within the stated constraints; the plan is editable before fan-out; the
  owner presses Start. No co-signature for egress or secrets missions (dropped for now).
- **D3.** The existing E20 caps apply to planning and judging turns; a cap hit makes the mission `blocked`.
- **D4.** God's Eye View is only the first example and the e2e009 test app (local install above), not a product
  dependency. Missions are app-agnostic: an app is a record (source web or desktop), nothing is built for one app.
- **D5.** The mission change cards (E36-S16/S17) build T1 changes through E14-S02 (MVP, sprint 11). T2 aux-code
  changes inside a mission wait until E14-S03/S04 exist (R2); there is no new approval path beyond E14's.

## Risks (named only, no new gates)
- Mission state split across queue, ledger and board: the ledger is the only writer; the board is a projection.
- A goal judgement can over-claim: `done` needs the owner's confirm or override (already in S06, not a new gate).
- E14-S02 / E16-S07 land in sprint 11 and T107 assumes T2 exists in principle: the runner only records a clean
  `capability_gap`; it never opens a proposal itself, so sprint 10 is not blocked if E14 slips.
- E16-S08 (virtual desktop) lands in the same sprint as the mission runner: if it slips, missions still run on web
  panes (T107 opens desktop only when the source exists); the suite keeps a desktop scenario only if the E16 card
  merges.
- Two new aux packages in one sprint: wave 0 makes the skeletons so wave-1 cards stay on disjoint files.

## Carried
- e2e008 must pass on main before sprint 9 wave 1.
- The pane slice (spec 008) is used as is; missions add only `mission_id`/`task_id` on `pane_action`. E16-S08 is the
  same viewer for desktop apps.
- The sprint 11 change slice is captured in `tasks.md` as prose; its four cards are written when that sprint starts.
## Owner decisions from the 2026-11-23 review (Cheng: "yes to all")
1. Core size ceiling raised to 45,000 lines (`scripts/core_size_budget.json`).
2. Mission home: one line per machine plus an openable task list; alerts only for real questions.
3. Goal achieved: the overlord judges against the success criteria with evidence; the owner confirms or overrides; nothing is done without him.
4. Missions first run on 2 Linux minions on the Linux box (sprint 10 e2e009); ryzen joins after the Windows sprint.
5. Sprint 8 finishes its last two waves before sprint 9 starts.
