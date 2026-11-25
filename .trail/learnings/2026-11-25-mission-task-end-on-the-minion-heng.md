---
title: "mission task end on the minion: done, capability gap, stamped pane_action"
author: Heng
date: 2026-11-25
branch: main
id: l-af9426aa
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/aux-node/src/wire_turns.ts
  - aux/packages/pane/src/controller/core.ts
  - aux/packages/aux-node/src/wire_services.ts
---

Rule: MissionRunner.sender (mission/src/runner/run.ts) sends task.result of a mission task with outcome done unless the turn named one, because mission tasks are judged with the mission (goal judgement + owner confirm, spec 009 scenario 7); overlord consume.ts otherwise records review and the card sits in Needs you. Rule: wire_turns.ts missionAgentPort maps a final answer starting 'CAPABILITY_GAP: <need>' to capability_gap (the docs/e2e009.md T115 contract), which the runner turns into task.blocked capability_gap with the need as detail. Rule: paneAppHost passes OpenParams.stamp {mission_id, task_id}; pane controller appendEvent (pane/src/controller/core.ts EventCtx.stamp) adds it to pane_action only (events.json lists mission_id/task_id as optional on pane_action, not on pane_opened/closed). Ruled out: MissionRunner.stampPaneAction/wrapAppend, since the A10 controller appends through its own core socket and never calls an aux appender.
