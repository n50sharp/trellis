---
title: "FakeClock.advanceBy must await CronService.#armWakeup tick promise"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_2fe12cb4
id: l-32276ae8
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/cron.ts
  - aux/packages/aux-node/src/cron.test.ts
---

Decided: CronService.#armWakeup (aux/packages/aux-node/src/cron.ts) returns its async tick promise p from the setTimeout callback, and FakeClock.advanceBy (aux/packages/aux-node/src/cron.test.ts) awaits soonest.fn() before looping to the next timer. Ruled out: (a) 'one run per agent when due together' deferring week handover (handover.ts dayDoneWaiters runs day and week in the same tick, both have agent_id null); (b) background runtime poll real timers (cron.test.ts polls cron.runs, and handoverDispatch returns ok immediately when useBackground() is true). Watch out: FakeClock.advanceBy previously slept 15ms; when CronService.tick() at Sunday 03:30 (system:background:daily) took >15ms under load, advanceBy exited before finally { this.#armWakeup() } armed Monday 03:00, leaving Monday 03:00 unfired.
