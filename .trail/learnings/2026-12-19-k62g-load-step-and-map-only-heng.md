---
title: k62g load step and map-only step check
author: Heng
date: 2026-12-19
branch: sf/trellis-harness/t_633b6b1f
cost: { minutes: 30, tokens: 106943 }
id: l-a470c047
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/step_loop.ts
  - aux/packages/mission/src/runner/steps.ts
  - aux/packages/mission/src/runner/step_loop.test.ts
  - aux/packages/mission/src/runner/steps.test.ts
---

Decided: the k62a load step ('Open OSIRIS and wait for the map to finish loading') was left not confirmed because appOpenStep (steps.ts) needed the app NAME in the step's object and appShownOnPage matched only app.name or the whole title inside the done-when; a mission given the app by address has no name, and the OSIRIS title page then matched nothing (confirmDoneWhen: 1 of 4 plain words). Replayed in step_loop.test.ts with the M-A1-r1 page lines: red on main. Fix: appOpenStep accepts a capitalised Name the step gives, appShownOnPage accepts the title's first part (before em dash or bar) when the step says it as a whole word; the page title is still the proof, so another site is never confirmed. Also pictureOnlyStep (steps.ts) + step_loop.ts check: a done-when only the map can show (no ON/OFF) is confirmed lenient on 'Step done: yes' when the app is open and lenientVerdict found no failure (owner default, not proven from a log: M-A3-r2's real search done-when and page were never logged). New one-line stepCheckLog (stderr) per check. Ruled out: port.confirm is not wired in production (only the StepPort interface at steps.ts and tests), so it cannot be why the check said no. Watch out: the real app.name of the k62a runs is NOT proven; do not read the test as proof of it. Not done: lenientVerdict in step_check.ts (not owned) still gives no evidence for a map-only step; the fix sits in step_loop.ts after it.
