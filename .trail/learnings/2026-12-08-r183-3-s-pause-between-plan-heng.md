---
title: "R183: 3 s pause between plan steps (stepPauseMs)"
author: Heng
date: 2026-12-08
branch: v1020-r183
id: l-663dfed7
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/mission_end_panes.test.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/r136_tab_joins_step.test.ts
  - aux/packages/aux-node/src/wire_services.test.ts
  - aux/packages/aux-node/src/wire_services_apps.test.ts
  - aux/packages/mission/src/plan/command_view.test.ts
  - aux/packages/mission/src/plan/resume.test.ts
  - aux/packages/mission/src/runner/r112c_approval.test.ts
  - aux/packages/mission/src/runner/r122_learn.test.ts
  - aux/packages/mission/src/runner/r127_attached_tab.test.ts
---

decided: MissionRunner #runSteps (aux/packages/mission/src/runner/run.ts) sets pauseNext where a step ends and the loop moves on (confirmed, doubt, skipped, watch done, nothing-chosen skip) and awaits #pauseBetweenSteps at the top of the next iteration, so never after the last step and never on a Retry (i stays). The wait goes through #untilStop (run.cutWay), so #halt (owner Stop / cancel) ends it at once and the next step reports stopped. Option stepPauseMs, DEFAULT_STEP_PAUSE_MS=3000; node reads KHEIRA_STEP_PAUSE_MS in missions.ts. Ruled out: reusing watchClock.sleep (tests with a hand-moved clock would hang). Watch out: every createMissionRunner in tests now passes stepPauseMs: 0; a new runner test without it pays 3 s per step.
