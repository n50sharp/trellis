---
title: "One run per mission: refuse new work while a run runs, close older runs' rows, record minion step lines"
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_05c2ca33
cost: { minutes: 17, tokens: 237848 }
id: l-ed113331
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/minion_step_lines.test.ts
  - aux/packages/aux-node/src/missions_one_run.test.ts
  - aux/packages/mission/src/plan/r12_one_run.test.ts
  - aux/packages/mission/src/findings/consume.ts
  - aux/packages/mission/src/plan/work.ts
  - aux/packages/aux-node/src/fleet.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/mission/src/chat/task_context.ts
  - aux/packages/aux-node/src/missions_d109e.test.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
---

Decided (v1.1.1 D12, 10 Dec bugs): plan/work.ts takeWork takes an optional deps.busyRun; aux-node missions.ts fills it (busyRun: a non-final claimed/running/blocked mission_task_states row of the CURRENT run, via taskRun/runNow) and takeWork throws runStillRunningText ('Run <n> of <mission> is still running; stop it first or wait.'). A claimed/running chat WATCH task (body.watch) does not count (R50 test missions.test.ts:555 adds work beside a watch); a blocked one does. A request for a new run goes through web.planRun (missions.ts): busy -> refused, planned -> askPlanApproval (one card per revision), done/failed -> startRerun + planAndPost, draft -> planAndPost; planningRun Set stops a second card while planning. assist.ts handOff/acceptWork: deps.work.busy -> post the line once, hand nothing; deps.work.planRun + request.steps -> plan card, never take (wire_ui_overlord.ts wires busy/planRun next to open). findings/consume.ts: a mission_state_change done|failed -> draft (Missions.rerun = new run) marks every non-final row of that mission final with block_reason 'superseded' (SUPERSEDED), once per event (mission_findings_seen), a late line from a superseded task is ignored, drive() ignores superseded rows. missions.ts blockFor/approvalOf only read the current run (ofCurrentRun) and sort updated_at with byTime (Date.parse) - text order puts '12:30+08:00' after '05:00Z'. Minion step lines: the mission runner's own sender (runner/run.ts #o.sender, 'Step n of m', the paused question) was a bare ledgerFirstSender in missions.ts startMinion, so machineWork (what the minion page's GET /mission/api/assist workLines reads) never saw them; fleet.ts now exports workNoteSender (machineWork.event then send) used by both minion senders. Tried and ruled out: gating via work.open (then the helper is never offered take_work and the owner gets no reason); making a running watch count as busy (breaks R50). Watch out: blockOf (plan/resume.ts) shows the NEWEST blocked row (last), so sort order matters; the assist busy/planRun paths are opt-in (absent in older tests like handoff_v0111.test.ts), the live path always has them; the overlord's own selfSender already records machineWork, so do not wrap the overlord path (double lines).
