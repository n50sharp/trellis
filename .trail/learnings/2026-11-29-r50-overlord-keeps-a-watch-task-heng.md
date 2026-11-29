---
title: "R50: overlord keeps a watch task's lease alive"
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_05039a98
cost: { minutes: 3, tokens: 70521 }
id: l-8b227cd3
scope: repo
status: active
replaces: l-8ae10e57
src: agent
---

Decided: the minion releases its lease at the first look (TaskRunner #finish), and runner/run.ts sender() turns that result into a task.progress with no lease_expires, so the real DispatchLoop.tick (reclaimStale, ACTIVE_STATES has running) would reclaim the watch task ~2 min later (task_blocked lease_expired, requeue, a second first look, then failure_breaker parks it). Fix is overlord side in aux-node/src/fleet.ts: holdWatchLeases() runs before every dispatch.tick and renews dispatch.leases for each claimed/running task whose body is chat_work + watch (lease 120 s, tick 5 s); it stops by itself when the task leaves running (stop, until, mission ended: cancelWorkTask records task_result done). ctx.now was added to startFleet so tests drive the fake clock. Ruled out: touching fleet/src/dispatch/reclaim.ts or minion/intake.ts (not owned, and a body-marker hold is enough); renewing from the minion (lease is released, would need its own timer and not survive cancel). Still true from the earlier text: the task stays running until the watch ends, the mission moves to judging only then, reply says 'was a draft' only for draft, watch state is in <stateDir>/chat-work.json. Watch out: tests that never run DispatchLoop.tick miss this; fleet.test.ts 'R50: a chat watch task is never reclaimed' drives the real tick over 4 checks past lease + grace.
