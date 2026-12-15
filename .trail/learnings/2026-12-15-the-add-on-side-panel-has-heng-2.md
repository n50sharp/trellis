---
title: "The add-on side panel has its own chat, and only a release raises the add-on version"
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_3357b33a
cost: { minutes: 5, tokens: 59075 }
id: l-1faf8579
scope: repo
status: active
replaces: l-2d795b5b
src: agent
touches:
  - aux/packages/browser-ext/src/sidepanel_review.test.ts
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/mission/static/assist-status.mjs
  - aux/packages/browser-ext/scripts/build.mjs
  - aux/packages/mission/src/browserext/service.ts
---

## Decided
The side panel shows the live wait line by calling the pages' one formatter, not a copy. The add-on build ships that file next to the review card files, so both panels use the same words. The line has its own timer and is updated even with steps off.
A feature change does not raise the add-on version: the node keeps its own copy of the current version and a test holds the two equal, so they are raised together by the release, which also stamps the built add-on with the release number.
## Tried and ruled out
Assuming the side panel draws with the pages' assist panel: it does not, it draws its own chat. Raising only the manifest version in a feature change: it passes the add-on tests and breaks a node test.
## Watch out
A new shared page file the side panel imports must be added to the copy list in the build script AND to the hard-coded list in the test that builds the add-on into a temp folder. The owner must reload the add-on after the release.
In the code: updateStatusLine in aux/packages/browser-ext/src/sidepanel.ts; formatAssistStatus in aux/packages/mission/static/assist-status.mjs; step 2 of aux/packages/browser-ext/scripts/build.mjs; buildAddon in aux/packages/browser-ext/src/sidepanel_review.test.ts; CURRENT_EXT_VERSION in aux/packages/mission/src/browserext/service.ts, held equal to static/manifest.json by the D63 test in browserext.test.ts.
