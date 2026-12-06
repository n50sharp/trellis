---
title: Exploring tries real features first and reloads only when closing fails
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_fc146d42
cost: { minutes: 11, tokens: 385008 }
id: l-9db2ec28
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/objective_d108g.test.ts
  - aux/packages/mission/src/learn/appwide.ts
  - aux/packages/mission/src/learn/explore.ts
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/mission/src/learn/objective_d108.test.ts
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/recorder.ts
  - bench/explore-score/remote-run.sh
  - bench/explore-score/run-on-ryzen.sh
---

## Decided
Exploring orders what an app does (layers, search, tools) before app chrome (language, layout, docking, help, attribution, sign-in or keys, share links), in both the seed-list pass and the visible-feature pass (isChrome in learn/appwide.ts, used by exploreObjectives in learn/objective.ts). It no longer loads the app before every press: settle() closes what a press opened (Escape, a close button the press itself brought up, the same toggle or panel opener again) and atStart() checks the start view; fresh() navigates only when that check fails, and the first time.
A score is only trusted when no other explore score run is going on Ryzen. The D108g run (commit f33c304d85, covers=1 working=0) is not a measurement of the change: its exploring pass ended after 9 s with 'CDP stream is closed'.

## Tried and ruled out
Skipping the panel path when a panel is left open was ruled out: the saved skill is recorded from the clicks since the last drop, so it would miss the step that opens the panel and its test run would fail. Re-pressing a plain button to close it was ruled out: only a switch, a control that shows a state, or a path opener is pressed again, or the button would do its work twice.

## Watch out
The final start-view check still loads the app once at the end, so a clean run counts two loads (start and end), see learn/objective_d108g.test.ts. atStart() needs every start control present (live-number names left out) and nothing revealed by a press visible; an app whose start controls come and go falls back to a load per press. Settings, preferences and options are deliberately NOT chrome: real layer switches often live behind them.
bench/explore-score/remote-run.sh uses one fixed browser debugging port (DPORT=9339). A second run's own Chrome cannot take the port, its 'Chrome on Windows answers' check passes against the first run's Chrome, and it dies when the first run finishes and stops that Chrome. The first run's last skill tests can be disturbed too. Before running run-on-ryzen.sh, look in ~/trellis-demo/ryzen-tests-live.log for a 'Ryzen explore score' line with no 'explore score done' yet. The per-run fix (a port per run, or a lock) was not made: the bench was outside that card's files.
Still unmeasured on a real 3D app: whether settle() in learn/objective.ts brings the start view back often enough to be faster than loading per press.
