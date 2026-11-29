---
title: D34 overlord auto-shows minion pane incl. extension tabs
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_dce3f28c
cost: { minutes: 1, tokens: 2360 }
id: l-189ce8d6
scope: repo
status: active
src: agent
---

Decided: an attached extension tab has no CDP page, so capturePane (fleet_panes.ts) answers it from the newest extension frame: createBrowserExt (browser_ext.ts) keeps the last frame per tab and the last one that fits SHOT_MAX_CHARS (a too-big frame is skipped, never re-encoded: no image lib in node); shot() gives 'waiting' (E_UNAVAILABLE 'waiting for the first picture', mapped by canvasstate/minion_panes.ts plain() to 409, client shotProblem in canvas-view.mjs) vs undefined (E_NOT_FOUND = closed). No-CDP nodes: fleet.ts (not owned) hands wireUiMinion panes=null when the controller is null, and making panes.controller a Proxy would flip fleet.ts selfHost; so main.ts registers the node's BrowserExtWiring with setNodeBrowserExt and wire_ui_minion.ts withExtTabs() wraps the controller (or ext.panes(null)) at call time, adding extShot. The extension already screencasts on attach (debugger_driver startScreencast), so no 'send frames now' request was needed. Auto-show: operate.mjs renderPanePickers picks the newest minion pane (active_at = ext tab opened_at, offline machines excluded) only when nothing was ever chosen; it is NOT posted to canvas-state, an explicit 'No pane' stays empty, and the shown pane is kept while valid so it does not jump. Ruled out: posting the auto choice as shared state (would override other screens). Watch out: R51's operate test now pre-sets slots to '' to test manual picking. Verified in real headless Chrome with a stub API: the Operation page showed 'effibit01 - God's Eye View' with the picture set, without picking.
