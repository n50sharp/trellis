---
title: Rollout closes the needs_change task when it re-issues the step
author: Heng
date: 2026-11-25
branch: main
id: l-302176df
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/changes/rollout.test.ts
  - aux/packages/mission/src/changes/rollout.ts
  - core/e2e/e2e009/scenarios_test.go
---

Decided: aux mission/src/changes/rollout.ts onChangeDecided, after tasks.create of the re-issued step, appends task_blocked {task_id: waiting task, block_reason needs_change, final: true, reissued_as, mission_id}. Why: findings/consume.ts drive() sets the mission state from mission_task_states without a ledger event; a non-final blocked task keeps the mission blocked forever after the re-issued copy is done (e2e009 S6 'mission state blocked after the change'). final:true makes it terminal (consume isFinalBlock default) and the kanban moves it to Done (block_final). e2e009 S6 now waits for running, judging or done: with every step done the state machine goes running -> judging, the only path to done. Watch out: the mission state set by drive() has no mission_state_change event, so ledger kind counts do not show it; read /mission/api/missions.
