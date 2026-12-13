---
title: "The two Operation pages share their parts as modules, page differences as arguments"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_bb2f7c1e
cost: { minutes: 23, tokens: 278644 }
id: l-b2810be5
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate-parts.test.mjs
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/minion-operate.html
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/minion-operate.css
  - aux/packages/mission/static/operate.mjs
---

Decided: the browser-connect dialog is aux/packages/mission/static/browser-connect.mjs (mountBrowserConnect), the mission list keys and the needs-you chip are mission-list.mjs (createMissionList, createNeedsYou), the canvas Showing list is canvas-source-list.mjs (createSourceList), and identical CSS is operate-shell.css, linked just before each page sheet. Differences that existed are kept on purpose: ticket error text (each page passes its own requestTicket: overlord says HTTP 500, minion says Ticket failed (500)); stopClicks and redrawOpenList are minion-only; type-ahead on the overlord skips non-mission rows (typeName returns an empty string).
Ruled out: moving every identical CSS rule. Rules that page-sheet tests read (.operate-shell, .operate-left, .confirm-dialog, .restart-dialog, .open-app-form, maximize/minimize rules, .canvas-shot, .browser-facts dd, the #assist-panel slot rules) stay in the page sheets. .open-app-row select must stay after .canvas-controls select: the Open app form sits inside .canvas-controls and both have the same specificity, so moving it to the earlier shared sheet would change min-width.
Watch out: a new module or sheet the minion page loads must be in PAGES in aux-node minion_pages.ts, or it is a 404 that stops the whole module graph. browser-connect is mounted before the live feed subscribes because the feed calls browser.renderStatus.
