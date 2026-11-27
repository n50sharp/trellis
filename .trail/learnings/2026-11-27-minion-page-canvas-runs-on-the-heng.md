---
title: Minion page canvas runs on the local pane controller
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_b1f33ebd
cost: { minutes: 20, tokens: 217190 }
id: l-d957eac9
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/minion-operate.html
  - aux/packages/mission/static/open-app.mjs
  - aux/packages/canvas/src/server/index.ts
  - aux/packages/canvas/src/server/types.ts
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/canvas/static/app.mjs
  - aux/packages/mission/src/openapp/minion.ts
---

Decided: the minion's own page (127.0.0.1:4480) gets a Main Canvas box. createCanvasRoutes (canvas/src/server/index.ts) was split out of startCanvasServer so the loopback server mounts the same GET routes (static page, /api/panes, stream) fed by the local core's live frames. minion_pages.ts canvasRoute adds /mission/api/minion/{panes,open-app,close-app} and POST /canvas/<node>/<pane>/{lease,input}; the lease goes straight to controller.applyLease (login owner) and input to an InputForwarder built in createMinionPaneHost (wire_ui_minion.ts), only ledger.append uses the core port. Opener label: stamp opened_by 'minion-page-owner' = owner, other owner_open_app = overlord, mission_task = mission. open-app.mjs is reused unchanged: minion-operate.mjs localOpenAppFetch answers its machines/known-apps/open calls from this machine (machine row hidden in CSS). /canvas/api/panes is merged from the controller list so a pane shows before its first frame. Ruled out: editing panes.ts / LivePaneController (not owned) to expose live input; calling core front door routes. Watch out: embedded canvas index.html also loads /mission/static/stop.mjs, which a minion does not serve (404, harmless). The stream test must keep pushing frames while it reads: the viewer registers only when the stream opens.
