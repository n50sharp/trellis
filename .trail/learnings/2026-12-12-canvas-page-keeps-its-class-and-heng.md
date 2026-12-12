---
title: canvas page keeps its class and paused-from guesses for the live stream
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_6cd7ca84
cost: { minutes: 4, tokens: 84753 }
id: l-7e11bd1f
scope: repo
status: active
src: agent
touches:
  - aux/packages/canvas/src/server/cache.test.ts
  - aux/packages/canvas/src/server/static-page.test.ts
  - aux/packages/canvas/src/server/index.test.ts
  - aux/packages/canvas/static/index.html
  - aux/packages/canvas/static/app.css
---

Decided: removed the dead chat form (#chat-form, #chat-input, #btn-chat-send, their listeners and CSS in aux/packages/canvas/static) and the p.class || inferApprovalClass(p) fallback where the page reads GET /api/panes pending_approval, because cache.ts #syncPendingApproval always sets class there. Ruled out: deleting inferApprovalClass and inferPausedFrom in static/app.mjs. The live stream is not enriched: server/index.ts onLiveMessage calls cache.ingest(msg) then viewers.broadcast(msg) with the raw core message, and the core live.overlay schema has neither class nor paused_from, so the page still gets action items, lease overlays and frame header leases without them; getSteps (the /steps route) returns the raw step too. Also listPanes lease.paused_from is missing when a pane is first seen paused with holder 'paused' and no lease id. Watch out: to drop the client copies, first make the core send class and paused_from on the live overlay (or enrich the message before broadcast in index.ts), then delete the page copies. cache.test.ts pins what the pane list always carries.
