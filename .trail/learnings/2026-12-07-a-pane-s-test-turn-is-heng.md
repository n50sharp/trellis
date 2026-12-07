---
title: "A pane's test turn is bounded: limit + 20 s grace, then the pane is given up as 'did not answer'"
author: Heng
date: 2026-12-07
branch: v1012-r151
id: l-74db3abb
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/index.ts
  - aux/packages/mission/src/learn/pane_turn.ts
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/trials.ts
---

decided: LearnService.verify runs its turn through withinBound(limitMs + turnGraceMs, ...) (pane_turn.ts; service.ts testTurn). A replay's limit is an AbortSignal checked only between steps (replay.ts), so a port.exec that never answers held the per-process pane turn, and every later test on that pane, for the life of the process (review F4, probe RV-151d). On expiry the turn ends with untested PANE_NO_ANSWER ('the pane did not answer'), the abandoned run gets an aborted 'gone' signal (it stops at its next step, and the retry loop and armRepair check it), and its late answer settles nothing: only verify's own post-race code writes the result into the skill file, so a late answer cannot overwrite a newer result. Grace 20 s (deps.turnGraceMs for tests); a run with no limit is capped at 60 s + grace. trials.ts puts a PANE_NO_ANSWER skill into 'down' (tried again when the open apps change, not every 30 s). ruled out: a timeout inside the pane port (several ports, minion and main machine alike; the bound must hold wherever the act hangs); abandoning without telling the run (it would go on clicking the pane the next test uses). watch out: an abandoned act that answers late still happened on the page (one stray click is possible); the bound includes the whole turn, so a long busy-retry run is also cut at limit + grace; withinBound does not cancel port.exec itself. Tests: pane_hang_r151.test.ts.
