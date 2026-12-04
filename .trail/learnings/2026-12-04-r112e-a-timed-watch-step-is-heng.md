---
title: "R112e: a timed watch step is run by the runner on a fixed grid, not as one agent turn"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_f7dfd8eb
cost: { minutes: 8, tokens: 166056 }
id: l-c2156b39
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/steps.ts
  - aux/packages/mission/src/runner/index.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/missions_watch_pictures.test.ts
  - aux/packages/mission/src/runner/types.ts
  - aux/packages/mission/src/runner/steps.test.ts
---

Decided: MissionRunner.#runWatch (runner/run.ts) runs a watch step itself: checks at start + k*every_s up to for_min (default 30 s / 10 min), never starts a check after the end time, never waits past it, and ends exactly at for_min (the grid that does not divide for_min waits out the rest). Each check = StepPort.watchRead({pane_id, step, target}) (runner/steps.ts); with no port reading it asks the machine's agent one short quiet turn (#watchViaAgent, JSON answer read by readingOf, 60 s wall). The port, not the runner, keeps the target while the page shows it and picks a new one that fits the goal when lost; the runner only compares the returned target with the last one to word the chat line (checkLine: 'Check n (m:ss of m:ss): ...', never 'Step N:' because chat/project.ts isTraceLine hides those). Pictures: StepPort.snap at start, on a target change and at the end, kept with every line in StepResult.watch for the report (r112report card). aux-node/missions.ts withWatchPictures gives the node a snap from ctx.pane.frame stored as an image blob. Two unreadable checks in a row pause with ONE question via #pause (Retry keeps watching on the same end time, Skip ends the watch and goes on, Stop ends the mission). Owner Stop during the watch: run.watching.stop() from MissionRunner.steer wakes the wait at once; ends task blocked owner_stopped. Tests use options.watchClock (fake now/sleep) so 10 minutes run in ms. Ruled out: one long agent turn for the whole watch (the old break-out in #runSteps; cannot post a line per check, cannot stop on time); per-check pictures (too heavy). Watch out: the agent read is the only part that can overrun the end time (capped by wall_s <= 60 s); a pause's wait is real time and does not extend the end time; nothing in this code names an app, the example flights live only in watch.test.ts.
