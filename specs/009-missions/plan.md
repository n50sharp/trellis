# Plan 009: Missions — the main Trellis system (E36)

Why this epic exists: Cheng, 2026-11-23 (Trellis topic): the harness is "built like a dashboard, not a operational usage"; after it is installed on one overlord and two minions, the mission view — not the build/schedules/approvals screens — is what the owner opens first and what operators day-to-day. Missions: from a high-level goal, plan, execute with minion agents through their God's Eye panes, track state, surface alerts, judge goals. Spec: `spec.md`. PRD epic `docs/spec/01-prd.md` E36. Card draft script (dry-run only, to be written at wave 0, **not** created in this plan): `../../scripts/s9_missions_cards.py`. All numbers below are ChiefEngineer estimates (marked "(new, CE estimate)" in the PRD) and still need dev3 calibration — they are not the Scrum Master's points.

## Size
New epic E36 = 15 stories, **96 points** (CE estimate). **R2 = 75 points** across S01-S11, **R3 = 21 points** across S12-S15. The mission core that makes the board useful before R2 polish is sprints 12-15 below. E36 has **0 MVP points** — it layers on E16 panes (R2), E31 queue and E17 shell, none of which exist at MVP; it is the first epic after M2's sprint 11 and the top of the R2 plan.

| Sprint | Theme | Stories (E36) | Pts |
|---|---|---|---|
| 12 | Mission core I: create from plain words, overlord plans and assigns, live mission board | S01, S02, S04 | 24 |
| 13 | Mission core II: minion executes through the God's Eye pane; progress, findings, evidence flow back | S03, S09 | 18 |
| 14 | Steering + alerts + evidence: goal-at-risk alert, approve/redirect/ask, pause-resume, replay; support tabs | S05, S08, S10, S11 | 23 |
| 15 | Close-out: goal judgement + report + home routing, hardening; e2e009 on 1 overlord + 2 minions | S06, S07 | 10 |
| (R3) | Templates, fleet-memory mining, offline redistribution, mission CLI | S12, S13, S14, S15 | 21 |

The PRD is the authoritative story set (E36-S01..S15); sprint boundaries are grouping only and will be re-sliced by dev3 at wave 0.

## Dependency order
Missions need E16 panes (sprint 8), E31 tasks + E13 events (sprint 9), E24 Windows service (sprint 10, so a Windows minion can run a mission) and E17 shell + E18 observability (sprint 11). So **E36 slots in as sprint 12 onward**, right after M2's sprint 11. It does not move any M2 story. **Displaced / re-prioritised (Cheng's explicit direction, 2026-11-23):** the missions focus is now the main line, so the M2 sequence keeps its calendar position but the R2 work that *would* have been picked first once M2 is done — the rest of E16 (virtual-desktop fallback, extension, replay polish), E14 T2 self-change breadth, E29 phone approval breadth — yields priority. The mission epic becomes the top of the R2 plan; anything E36 does not need is deferred.

## Shape of each sprint
- Wave 0 (orchestrator): contracts — the `mission_*` event payload schemas (created, planned, state_change, goal_judgement, goal_confirmed, goal_overridden, report) plus `mission_finding`, and the `fleet.db` extension tables (`missions`, `mission_tasks`); everything else reuses existing `task_*`/`pane_action`/`notification` events; `mission.plan` / `mission.create` aux/API entries; the God's Eye pane policy rule for the suite.
- Waves 1-2 (builders): mission planner driver (overlord aux A9), minion mission-task runner (minion aux, wraps the sprint-8 driver), mission board + findings timeline (dashboard A2), alert/approval wiring (reuses K15/E29/E28).
- Wave 3: wiring and config; the e2e009 suite; owner watches one live mission (O9k).

## Exit test
Suite `e2e009` on the real tailnet (same pattern as e2e008): one overlord, two Linux minions, the God's Eye view app pane on all three, owner device from the host. Scenarios 1-7 of `spec.md`: create and plan in plain words, tasks reach minions, minion executes through the pane and reports findings/evidence, live board, alert with approve/redirect/ask, goal judgement + report with `done`/`failed`, support tabs. Sprite-4-to-8 suites stay green; `ledger.verify` passes on both nodes after a failed mission too.

## Owner decisions needed
- **D1. Mission view as default route.** *Recommended:* yes, per Cheng's words — after install + first run, `/mission/` is home; fleet/approvals/schedules/self-change move under a support tab (S08, S09). Alternative: keep the old home and add a mission tab (keeps E36 smaller but contradicts the direction).
- **D2. How much planning autonomy.** *Recommended:* the overlord agent plans on its own within the stated constraints (S02), and the plan is reviewable/editable before it fans out (spec decision 3); Co-signature only for missions touching egress/secrets (matches PRD Q3). Alternative: every mission needs explicit approval before any task starts.
- **D3. Which cap for mission planning turns.** *Recommended:* the existing per-task caps (E20) apply to the planning turn; a mission whose plan fails caps is `blocked`, not silently retried.
- **D4. First real mission apps.** *Recommended:* God's Eye view (the app Cheng runs on all 3 machines) as the e2e009 pane app; its hosts in policy for the suite. No login — logins wait for vault fill (E16-S06).

## Risks
- **Mission state is split across queue + ledger + board projection; drift causes a wrong "done".** Mitigation: the ledger is the only writer of `mission_*`; the board is a pure projection (`trellis aux rebuild`), and `done`/`failed` require the goal-judgement event, never a projected guess.
- **The overlord is the planner and the single point of mission failure.** Mitigation: same as E11/E26 — the overlord never holds minion work; a dead overlord leaves minions in orphan mode (safe, still working); missions resume from the replicated ledger on overlord restore.
- **Goal judgement by an agent can over-claim.** Mitigation: every criterion is judged against evidence refs (blobs), the owner confirms or overrides (S08), and the raw judgement + evidence replay is in the report; no auto-"done" without a human. This is the core of the "evidence over claims" preference.
- **Alerts could storm the owner during live ops.** Mitigation: dedupe per mission+finding, route by severity through E29 (quiet hours), goal-at-risk only when a criterion is judged likely-unmet, and per-mission mute.
- **Scope pull: E36 could swallow the whole R2 plan.** Mitigation: keep the "MVP vs later" line in `spec.md`; only the mission core (52 pts) is in the near line; learning/templates/redistribution stay R3.

## Carried
- Sprint 4-8 suites green; e2e008 must pass on main before wave 3.
- The pane slice (spec 008) is used as-is; the mission epic adds only `mission_id`/`task_id` onto `pane_action` for timeline linking, no redesign.
- M2's sprint 11 dashboard work stays; the mission home is added on top of the E17 shell (not instead of the support screens).