---
title: "A test run's keep -> run -> put back is one per-pane turn; verify inside it does not wait for itself"
author: Heng
date: 2026-12-07
branch: v1012-r151
id: l-34febfb7
scope: repo
status: active
replaces: l-7f0d7240
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/learn/index.ts
  - aux/packages/mission/src/learn/service.ts
---

decided: inPaneTurn / aroundOnPane live in aux/packages/mission/src/learn/pane_turn.ts (moved out of service.ts). The aux-node testAround (wire_learn.ts) is aroundOnPane: keep the app's saved state, hold the Learn API capture, run, release, put back = ONE turn on the pane, and explorePort.verify wraps each skill's put back -> LearnService.verify -> put back in a turn too. Before, two runs on one pane did keep A, keep B, put back A, put back B: B kept what A had pressed and put THAT back as the owner's state. Re-entrance: inPaneTurn remembers the panes the running code already holds in an AsyncLocalStorage, so LearnService.verify (which takes its own turn per pane, R151) called inside a keep/put-back turn runs at once; a plain queue would wait for itself forever. Queue order per process, different panes never wait for each other, a failed turn frees the pane. ruled out: a second lock on the keeper only (verify and the keeper would still interleave with other callers); passing a 'I hold the pane' flag through verify's options (every caller, including the arrival's staged service, would need it). watch out: the explore keeper (keptState) lives for the whole session and is put back after EACH skill's run now plus once at the end; the AsyncLocalStorage context follows awaits but not a callback run from a timer started outside the turn. Tests: pane_turn.test.ts (A keep/hold/run/release/putBack then B; control without turn interleaves).
