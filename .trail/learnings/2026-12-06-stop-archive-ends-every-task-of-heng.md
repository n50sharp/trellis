---
title: Stop/archive ends every task of the mission in the queue and on the machine
author: Heng
date: 2026-12-06
branch: main
id: l-35b1e2a2
scope: repo
status: active
src: agent
touches:
  - "aux/packages/aux-node/src/missions.ts#taskCanceller"
  - "aux/packages/mission/src/runner/run.ts#stopTask"
---

Decided: taskCanceller.cancelAll records task_blocked block_reason 'cancelled' (with the open run's run_id) in the overlord's fleet queue for every task not done/accepted/blocked, and sends task.cancel to every machine that claimed or was assigned it, blocked ones included; archiving an already-ended mission and stopping a blocked one run it too. Before, only task.cancel was sent: a task whose mission-runner turn never resolved (paused on the owner, a watch, a page call) stayed 'running' in the queue; after the minion's aux restart its lease expired, reclaim requeued it (task_assigned assign) and the queue sent the archived mission's task again, with the live mission's task queued behind it. Machine side: MissionRunner halts a run (#halt: stopAsked, answers a paused step 'stop', stops a watch, cancels the turn) on the TaskContext abort signal, on endMission for that mission, and on stopTask (the overlord's own cancelTask). Watch out: the minion's later task.blocked for an already-blocked task is rejected by the queue projection (cannot block a blocked task); that is expected.
