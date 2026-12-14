---
title: K8 take_over and hand_back on add-on tabs
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_6bd682f1
id: l-36856308
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/canvas/static/app.mjs
  - aux/packages/mission/src/browserext/holds.ts
  - aux/packages/mission/src/browserext/service.ts
---

Decided: route applyLease for ext- panes in aux-node browser_ext.ts wrapPanes to BrowserExtService.applyLease, backed by owner hold state in mission/src/browserext/holds.ts (setOwnerHold/clearOwnerHold/isOwnerHeld/leaseOf/consumeNote). While held/paused, BrowserExtService.act refuses agent actions with plain words ('This is a tab of your own browser: use it directly; the agent is paused'); hand_back/resume_agent clears the hold and delivers the note on the next act summary. In canvas/static/app.mjs sendInputBatch, ext- panes show the same plain words instead of posting /input. Ruled out: adding ext- pane leases to pane/src/controller/pane.ts (add-on tabs are owned by BrowserExtService, not PaneController). Watch out: unknown ext- pane ids still return E_NOT_FOUND.
