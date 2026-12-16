---
title: "browser_ext + panes: reconnect window waits OPEN_TAB_WAIT_MS and reports reconnecting"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_7116c150
id: l-200f6d7e
scope: repo
status: active
replaces: l-fca9f70a
src: agent
touches:
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/aux-node/src/browser_ext.ts
---

Decided: in aux/packages/aux-node/src/panes.ts createAddonLink, expose isReconnecting() checking startedAt/lastConnectedAt/lastRows (60s window whenever paired, including first 60s after node start), and wire it via BrowserExtWiringOptions.isReconnecting in startPanes through a late-bound addonLink. In aux/packages/aux-node/src/browser_ext.ts createBrowserExt, combine o.isReconnecting() with local wasConnected/disconnectedAt (<60s via o.now ?? Date.now, synced on onPane and status checks). While reconnecting, panes.open waits OPEN_TAB_WAIT_MS (45s) instead of 8s and asEdgeNotRunning/unavailable/notOpenedText return 'The Kheira add-on is reconnecting (it was just updated). Try again in a minute.' instead of 'Edge is not running'. Ruled out: checking b.list() for x-addon-reconnecting in browser_ext.ts (the base pane list never has that placeholder row; createAddonLink adds it outside browserExt.panes). Watch out: createAddonLink.isReconnecting counts the first 60s after node start (Math.max(startedAt, lastConnectedAt)) as reconnecting whenever a pairing is stored, so after a node restart with Edge closed, pane_open waits 45s and says 'reconnecting' until 60s have elapsed.
