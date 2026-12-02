---
title: "D65: every explicit Trellis-browser open carries trellisOnly, both the fleet handler and the minion page host"
author: Heng
date: 2026-12-02
branch: sf/trellis-harness/t_2e6e288d
cost: { minutes: 3, tokens: 62271 }
id: l-4fd32e1d
scope: repo
status: active
replaces: l-ebd1de0a
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/aux-node/src/wire_ui_minion.test.ts
---

Decided: two code paths open Trellis's own browser on a node whose controller is wrapped by browserExt.panes (R101a auto rule): mission/src/openapp/minion.ts (fleet open_app handler) and aux-node/src/wire_ui_minion.ts createMinionPaneHost.open (the minion page's POST /mission/api/minion/open-app, minion_pages.ts handleMinionOpenApp, for real_browser false and the auto fallback). Both now pass trellisOnly: true, which browser_ext.ts panes(base).open honours by going straight to base.open and does not hand on to the controller. Only the agent's pane_open (no marker) keeps the auto rule. Ruled out: fixing only the fleet handler (the first D65 commit did; the minion page still answered opened_in trellis_browser while a real x- tab opened). Watch out: any new caller that opens Trellis's own browser through the node controller must set trellisOnly; minion_pages.ts still labels opened_in trellis_browser unconditionally for host.open, which is only true because of the marker, so keep them together. Tests: wire_ui_minion.test.ts D65 route test (startMinionPages + createMinionPaneHost on ext.panes).
