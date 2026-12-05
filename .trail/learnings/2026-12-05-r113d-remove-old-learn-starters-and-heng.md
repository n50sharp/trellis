---
title: "R113d: remove old learn starters and add-on learn approval cards"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_911daa46
id: l-7f414a59
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/browser-ext/src/sidepanel_api.test.ts
  - aux/packages/browser-ext/src/sidepanel_api.ts
  - aux/packages/browser-ext/src/sidepanel_api_flow.test.ts
  - aux/packages/browser-ext/src/sidepanel_approvals.test.ts
  - aux/packages/browser-ext/test/learn_ext.test.ts
  - aux/packages/mission/src/browserext/http.test.ts
  - aux/packages/mission/src/browserext/http.ts
  - aux/packages/mission/static/learn.css
  - aux/packages/mission/static/learn.test.mjs
---

Decided: removed startLearnApi, startLearnRec, decideLearnApproval from browser-ext/src/sidepanel_api.ts, removed #learn-approvals rendering from browser-ext/src/sidepanel.ts (while triggering pollChat after startWatchLearn so chat Approve/Deny buttons appear promptly), removed learn/api/start, learn/rec/start, learn/approve from mission/src/browserext/http.ts (keeping stop routes and learn/watch/start), and removed dead .learn-api-toggle/.learn-api-badge rules from mission/static/learn.css. Watch out: mission/src/browserext/browserext.test.ts (outside owns:) still tests learn/rec/start and learn/api/start at lines 456-471 and will fail until updated.
