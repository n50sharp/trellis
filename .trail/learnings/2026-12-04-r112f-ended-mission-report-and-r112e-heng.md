---
title: "R112f: ended mission report and R112e watch Stop cancel"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_abe4142f
id: l-dc51101c
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/mission/src/kanban/project.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/runner/steps.ts
  - aux/packages/mission/src/runner/watch.test.ts
  - aux/packages/mission/static/chat.css
  - aux/packages/mission/static/chat.mjs
  - aux/packages/mission/static/kanban.css
  - aux/packages/mission/static/kanban.mjs
---

Decided: (1) R112e review fix: MissionRunner.agents(inner) captures #cancelTurn, and #runWatch stopWatch() calls it when an agent-read watch check is in flight so owner Stop ends the watch immediately instead of waiting up to 60s. (2) R112f: #runWatch records WatchTargetSpan (from_s, to_s, summary) and still pushes a StepResult when stopped; sender() attaches step_results to task.result and task.blocked so the overlord receives them across nodes. (3) buildMissionReport (mission/src/kanban/report.ts) formats one plain-words report (objective, verdict, steps/ways/confirmed, watch targets with times, start/end pictures); aux-node/src/missions.ts posts it once per ended mission (done/failed/stopped) after the pollOnce batch as mission_msg (msg_id report:<id>, carrying report) and KanbanProjection keeps it on KanbanBoard.report; static/kanban.mjs and static/chat.mjs render the report card and picture thumbnails. Ruled out: separate report-only event kind (mission_msg + KanbanProjection keeps Agent Chat and board card in sync with one ledger event, deduplicated via reportedMissions). Watch out: chat.mjs picture-line regex must use non-greedy (.+?) before ': ' because timestamps like (0:00) contain colons.
