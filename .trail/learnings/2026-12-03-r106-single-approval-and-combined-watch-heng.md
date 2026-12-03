---
title: "R106: Single approval and combined watch/start route for Watch/Learn"
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_c043203a
id: l-a9f6ea9a
scope: repo
status: active
replaces: l-93ecada2
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.test.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/browser-ext/src/sidepanel_api.test.ts
  - aux/packages/browser-ext/src/sidepanel_api.ts
  - aux/packages/mission/src/browserext/http.ts
  - aux/packages/mission/src/assist/approvals.ts
  - aux/packages/mission/static/learn.mjs
  - aux/packages/browser-ext/test/r84.test.ts
---

Decided: (1) Keep task_id prefix learn-rec:<pane>:<seq> in aux/packages/aux-node/src/wire_learn.ts (createLearnWiring / ext.setLearnHandler) so runApprovalKind in aux/packages/mission/src/assist/approvals.ts classifies the coalesced Watch/Learn card as 'learn_api' ('It waits until you answer', not 'I will wait 0 s.'). (2) Add POST /mission/api/browser/learn/watch/start in aux/packages/mission/src/browserext/http.ts (calling handler.startRec then handler.startApi in one HTTP request under one approval, with recFailedFast guard so a pre-approval rec failure does not start api), and update startWatchLearn in aux/packages/browser-ext/src/sidepanel_api.ts to call learn/watch/start directly. Kept learn/rec/start and learn/api/start working for older callers (aux/packages/mission/static/learn.mjs, tested by minion-operate.test.mjs). Ruled out: relying on await Promise.resolve() between two separate HTTP requests in startWatchLearn, because HTTP arrival order is not guaranteed across the wire. Watch out: aux/packages/browser-ext/test/r84.test.ts (outside owns) still asserts that startWatchLearn sends 2 separate requests (/learn/rec/start + /learn/api/start) and fails until updated.
