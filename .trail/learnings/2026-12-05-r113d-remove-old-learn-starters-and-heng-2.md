---
title: "R113d: remove old learn starters and add-on learn approval cards"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_911daa46
id: l-13043f36
scope: repo
status: active
replaces: l-7f414a59
src: agent
touches:
  - aux/packages/mission/src/browserext/browserext.test.ts
---

Decided: removed startLearnApi, startLearnRec, decideLearnApproval from browser-ext/src/sidepanel_api.ts, removed #learn-approvals rendering from browser-ext/src/sidepanel.ts (while triggering pollChat after startWatchLearn so chat Approve/Deny buttons appear promptly), removed learn/api/start, learn/rec/start, learn/approve from mission/src/browserext/http.ts (keeping stop routes and learn/watch/start), removed dead .learn-api-toggle/.learn-api-badge rules from mission/static/learn.css, and updated mission/src/browserext/browserext.test.ts D59 test to use learn/watch/start.
