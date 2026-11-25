---
title: Dispatcher re-checks a task is still ready before sending task.assign
author: Heng
date: 2026-11-25
branch: main
id: l-97cc596c
scope: repo
status: active
src: agent
touches:
  - aux/packages/fleet/src/dispatch/send.ts
---

Decided: Dispatcher.dispatchReady (fleet/src/dispatch/send.ts) re-reads queue.store.get(task).state right before each send. The ready list is taken before await minions() (fleet.status) and the per-task fleet.send awaits; a task.claim consumed meanwhile (consume.ts records task_claimed, then dispatcher.settle) removed the in-flight entry, so the stale pass re-sent the claimed task with a fresh run_id. Live e2e009: minion 2 got two assigns ~170 ms apart, TaskRunner.assign superseded run 1 with run 2, the overlord refused the second claim ('cannot claim a claimed task') and every progress/result of run 2 ('run is not open'): check task never Done, gap task never blocked (S3 flake). Ruled out: two dispatchers, JetStream redelivery (same run_id would be a duplicate). Test: send.test.ts 'a claim that lands while a pass waits ...'.
