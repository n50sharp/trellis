---
title: Test runs of skills on one pane queue up per pane; a busy pane is never a failure of the skill
author: Heng
date: 2026-12-07
branch: v1012-r151
id: l-7f0d7240
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/skilltest.test.ts
---

decided: LearnService.verify (aux/packages/mission/src/learn/service.ts) runs each test inside inPaneTurn(paneId), a per-PROCESS queue (not per service: the arrival test stages skills in a LearnService of its own). It covers every caller at once (explorePort.verify after exploring, trials tick, check-up, arrival, Watch/Learn stop), on the main machine (overlord + n-local in one process) and on a minion alike, because the pane controller lives in that process. The time limit starts when the run's turn starts, not while it waits. A refusal 'another pane.act is running on this pane' / controller_busy is retried (4 tries, 1.5 s apart) and, if the pane stays busy, ends untested with PANE_BUSY_REASON: neverTried() is true for it, so trials test it again at the next look. A limit used up before step 1 (replay 'Stopped before step 1' from our own timer) is untested 'the time was up', not not_working. ruled out: a lock only in wire_learn trials/explorePort (the other callers still collide); recording busy as not_working and relying on repair (a working skill is then hidden from planners, R141). watch out: replay.ts turns the controller's error into plain text 'Step N (click) did not run: <error>', so busy is recognised by its words in the reason; a run that is queued behind a slow test waits its whole turn; testAround (site-state keep/putBack) still happens outside the queue, so two test runs on one pane can still swap saved state around each other's run. Tests: skilltest_busy_r151.test.ts.
