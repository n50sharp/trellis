---
title: "R157: only machines a mission's steps use may block it as offline; the main machine never does"
author: Heng
date: 2026-12-07
branch: v1013-r155
id: l-1d7fb7c4
scope: repo
status: active
src: agent
touches:
  - "aux/packages/aux-node/src/missions.ts#degradedTick"
  - "aux/packages/mission/src/degraded.ts#degraded"
---

degradedTick (aux-node/src/missions.ts) and degraded() (mission/src/degraded.ts) must judge offline only the machines a mission's steps use, and never this node itself. Two causes made a mission pinned to Ryzen show 'A machine is offline' (R157, Changi run on Ryzen): (1) degradedTick took EVERY running task of the mission, so a clean-up task waiting on an unused machine (plan/fanout.ts cleanupMachines puts one on every online minion when a step is 'capability:') degraded the mission when that machine, the Linux test minion, went offline; (2) the main machine runs its own steps through selfRunner (fleet.ts selfSender -> consumeTaskEvent, never over the bus), so it never reached lastSeen and 'never seen counts as offline' blocked every mission with a step on n-local, and any progress line flipped it back (FindingsConsumer.drive). Decided: degradedTick marks its own node seen (getSelfId) and passes degraded() a per-mission 'used' list = machines (assignee or last claimant) of the mission's tasks that are not clean-up-only (task body cleanup === true; a work task with cleanup_last counts); a running task on any other machine is neither degraded nor blocks, a mission without a 'used' entry behaves as before. Ruled out: ignoring offline machines by name or by mission.machines (names and node ids differ; the tasks are the truth); counting only plan rows (chat take_work tasks are not plan rows). Watch out: a new helper task that only cleans up must carry body.cleanup = true, or its machine blocks the mission when offline.
