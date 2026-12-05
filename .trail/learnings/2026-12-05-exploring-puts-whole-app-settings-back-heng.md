---
title: Exploring puts whole-app settings back and the bench resets saved settings
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_39f21a7e
cost: { minutes: 11, tokens: 176712 }
id: l-e1cba8c3
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/appwide.ts
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/mission/src/learn/objective_appwide.test.ts
  - aux/packages/mission/src/learn/objective_d108.test.ts
  - aux/packages/mission/src/learn/risk.ts
  - aux/packages/mission/src/learn/explore.ts
  - bench/explore-score/run-explore.mjs
  - bench/explore-score/explore-lib.mjs
---

Decided: a press that changes how the whole app looks or reads (language, layout/docking, theme, units, panel size) is classified by appWideKind() in learn/appwide.ts (by name, or by the heading of the list it sits in) and handled by pressAppWide() in objective.ts: at most once per kind, only when planPutBack() knows the way back BEFORE pressing (a switch pressed again, or the sibling choice the page shows as in use: pressed/checked/selected state), then the way back is pressed and checked on a fresh look. No skill is kept for such a press (a test run would change the app again). A choice with no known way back is not pressed and is told once per kind ('the layout choices (Dock to the right)'). If the put-back fails, exploring stops (stopped flag in over()) and the closing message says so. At the end exploreObjectives reloads the start page and names any start-view control that is gone (startViewMissing). Bench: run-explore.mjs copies the app's site storage (readSiteStorage), clears it before the explore pass, and resets to the copy plus the start address before every test run (resetSiteStorage); storageChanges() reports changed keys by name only as a finding. Ruled out: pressing the first language and relying on a reload (the language is a saved setting, a reload keeps it); pressing every language to see each works (30 presses, each needing a put-back); guessing the original choice without state (could press a second wrong language). Watch out: apps whose language/layout buttons show no pressed/selected state are never pressed, by design, so they are only found by the end check if something else changes them; the old D108 'first language is pressed' test now expects no press without state. Do not add features.add(after) to pressAppWide: it would list the translated names as new features.
