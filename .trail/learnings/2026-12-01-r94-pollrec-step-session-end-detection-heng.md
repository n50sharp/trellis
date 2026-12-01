---
title: R94 pollRec step-session end detection
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_847c61cf
id: l-a223f3f4
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/learn.mjs
  - aux/packages/mission/static/learn.test.mjs
---

Decided: in learn.mjs pollRec, test s.state !== 'recording' (LearnSession uses state, not status) and treat E_NOT_FOUND from GET /mission/api/learn/<id> as session ended via endStepRec(). Ruled out: checking s.status (never sent by LearnService.status) or swallowing 404 in catch (LearnService.stop deletes finished sessions from live). Watch out: test mocks for GET /learn/<id> must include state: 'recording' and return 404 E_NOT_FOUND when stepSession is null.
