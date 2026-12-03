---
title: "R106: Single approval and combined watch/start for add-on and pages"
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_c043203a
id: l-a5055957
scope: repo
status: active
replaces: l-a9f6ea9a
src: agent
touches:
  - aux/packages/mission/static/learn.mjs
  - aux/packages/mission/static/learn.test.mjs
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/assist/approvals.ts
  - aux/packages/mission/src/browserext/http.ts
  - aux/packages/browser-ext/src/sidepanel_api.ts
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/apilearn.ts
  - aux/packages/mission/src/learn/apilearn.test.ts
  - aux/packages/mission/static/minion-operate.test.mjs
---

Decided: (1) Keep task_id prefix learn-rec:<pane>:<seq> in aux/packages/aux-node/src/wire_learn.ts so runApprovalKind in aux/packages/mission/src/assist/approvals.ts classifies the coalesced Watch/Learn card as 'learn_api'. (2) POST /mission/api/browser/learn/watch/start in aux/packages/mission/src/browserext/http.ts runs handler.startRec then handler.startApi in one HTTP request under one approval (with recFailedFast guard); legacy learn/rec/start and learn/api/start stay working for older callers. (3) Both startWatchLearn (aux/packages/browser-ext/src/sidepanel_api.ts) and start() for isExtPane(pane) (aux/packages/mission/static/learn.mjs) now call POST /mission/api/browser/learn/watch/start once and map rec/api/rec_error/api_error. (4) Non-add-on Kheira-browser panes (/mission/api/learn/start + /mission/api/learn/api/start) already ask once: LearnService.start (aux/packages/mission/src/learn/service.ts) has no approval gate, and ApiLearnService.start (aux/packages/mission/src/learn/apilearn.ts) asks once (proven by aux/packages/mission/src/learn/apilearn.test.ts). Ruled out: await Promise.resolve() between two separate HTTP requests in either startWatchLearn or learn.mjs, because HTTP arrival order is not guaranteed. Watch out: aux/packages/mission/static/minion-operate.test.mjs:1156 (outside owns) still asserts rec/start + api/start for browser_ext panes and fails until updated.
