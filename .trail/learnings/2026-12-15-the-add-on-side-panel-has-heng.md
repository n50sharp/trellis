---
title: "The add-on side panel has its own chat, so a change to the pages' chat panel does not reach it"
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_3357b33a
cost: { minutes: 6, tokens: 145957 }
id: l-2d795b5b
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/scripts/build.mjs
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/browser-ext/static/manifest.json
  - aux/packages/browser-ext/static/sidepanel.css
  - aux/packages/browser-ext/static/sidepanel.html
  - aux/packages/browser-ext/src/sidepanel_status.test.ts
  - aux/packages/mission/static/assist-status.mjs
---

## Decided
The side panel shows the live wait line by calling the pages' one formatter, not a copy. The add-on build ships that file next to the K21 card files, so both panels always use the same words. The line has its own timer and is updated even with steps off.
## Tried and ruled out
Assuming the side panel draws with the pages' assist panel (the K17 card said so): it does not; sidepanel.ts draws its own chat from sidepanel_api.ts.
## Watch out
A new mission/static file the side panel imports must be added to the copy list in the build script AND to the hard-coded list in the test that builds the add-on into a temp folder for the review card; missing the second one fails that test with a copy error, not an import error. The K22 card did not own that test, so check its list holds assist-status.mjs: without it the test fails.
In the code: updateStatusLine in aux/packages/browser-ext/src/sidepanel.ts; formatAssistStatus in aux/packages/mission/static/assist-status.mjs; step 2 of aux/packages/browser-ext/scripts/build.mjs; buildAddon in src/sidepanel_review.test.ts.
