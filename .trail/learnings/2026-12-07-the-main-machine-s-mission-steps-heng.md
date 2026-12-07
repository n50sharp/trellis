---
title: "The main machine's mission steps report through its own TaskRunner sender, so they run, show and stop like a minion's"
author: Heng
date: 2026-12-07
branch: v1012-run
id: l-657c36b0
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/mission/src/chat/api.ts
  - aux/packages/mission/src/runner/progress.ts
  - aux/packages/mission/src/runner/types.ts
---

R145 (Ryzen v1.0.11, m-01M966Y9DYFVBVE8RGV06FW520). Root cause: aux-node/src/missions.ts startOverlord built localMissionRunner with a no-op progress sender, so every MissionRunner #reporter line (Step n of m, heartbeats, the paused question) of a step on the overlord was dropped; the queue only moves claimed->running on task_progress (fleet/src/queue/projection.ts), so the task stayed claimed and chat/api.ts post refused Stop (only state running was steered). Decided: startOverlord wraps local.runner.sender to keep the inner sender fleet.ts startOverlord passes (selfSender -> consumeTaskEvent) and the runner's progress goes there, exactly as a minion's goes to ledgerFirstSender. chat/api.ts post also steers a claimed task (it is on its machine already) and target() prefers running, then claimed. Ruled out: changing fleet.ts (its selfSender already applies task.progress). Watch out: progress sent before fleet.ts wrapped the sender (no step runs then) is dropped as before. POST /mission/api/<id>/stop on a running mission was already handled (R113m stopRunningMission). Test: aux-node/src/missions_r145_self_steps.test.ts runs startMissions + startFleet on one state dir.
