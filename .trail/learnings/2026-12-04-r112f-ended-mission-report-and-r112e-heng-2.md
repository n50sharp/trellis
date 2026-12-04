---
title: "R112f: ended mission report and R112e watch Stop cancel"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_abe4142f
id: l-bb3a1814
scope: repo
status: active
replaces: l-dc51101c
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
---

Decided: (1) R112e review fix: MissionRunner.agents(inner) captures #cancelTurn, and #runWatch stopWatch() calls it when an agent-read watch check is in flight so owner Stop ends the watch immediately instead of waiting up to 60s. (2) R112f: #runWatch records WatchTargetSpan (from_s, to_s, summary) and still pushes a StepResult when stopped; sender() in mission/src/runner/run.ts attaches step_results to task.result and task.blocked. Because fleet/src/dispatch/consume.ts drops uncopied fields when writing task_result/task_blocked to the overlord ledger, aux-node/src/missions.ts captures step_results from port.subscribe (task.result/task.blocked fleet deliveries) and from localMissionRunner's wrapped runner.sender (local tasks), persisting them as mission_step_results ledger events so they survive restarts. (3) buildMissionReport (mission/src/kanban/report.ts) formats one plain-words report (objective, verdict, steps/ways/confirmed, watch targets with times, start/end pictures); aux-node/src/missions.ts posts it once per ended mission (done/failed/stopped) after the pollOnce batch as mission_msg (msg_id report:<id>, carrying report) and KanbanProjection keeps it on KanbanBoard.report; static/kanban.mjs and static/chat.mjs render the report card and picture thumbnails. Ruled out: separate report-only event kind (mission_msg + KanbanProjection keeps Agent Chat and board card in sync with one ledger event, deduplicated via reportedMissions); relying on task_result/task_blocked ledger events alone to carry step_results across nodes (stripped by consumeTaskEvent). Watch out: chat.mjs picture-line regex must use non-greedy (.+?) before ': ' because timestamps like (0:00) contain colons; consumeTaskEvent strips extra payload fields at the node boundary.
