---
title: "minion pages: one route table, pane host only with canvas"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_19062f00
cost: { minutes: 8, tokens: 113705 }
id: l-c8132b95
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/aux-node/src/minion_pages.test.ts
---

Decided: minion_pages.ts now has one apiRoutes table [method, path, handler] for GET minion/panes, POST minion/open-app and POST minion/close-app, one errorStatus() (400/501/502) in sendOpError, and one pane-row mapper in /canvas/api/panes. The old code answered open-app and panes twice (inside canvasRoute and again in route()). The pane host counts only when canvas is set too (const host = panesHost && canvas): a host without canvas lists only the add-on's panes and has no open-app host, exactly as before. /ops/stop is an explicit chain: approvals, then the restart hook (its 2xx answer stops this machine), then our own answer. No res.once('finish') and no stoppedByUs flag. Ruled out: serving static files by a deny-list (owner decision, security); the file list PAGES stays a list. Watch out: a request without a pane host answers 404 (not 405) because ui.handle sits before the method check; the pin tests N14 in minion_pages.test.ts hold the 6 setups x 10 requests. The file-list test pagesNeededBy walks minion-operate.html imports and ensureCss names against MINION_STATIC_NAMES; theme/ files are served by their own route and are skipped. The stop now happens when the hook returns, not at 'finish'; a client that hangs up early no longer cancels the stop.
