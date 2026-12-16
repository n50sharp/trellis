---
title: "browser_ext: reconnect window waits OPEN_TAB_WAIT_MS and reports reconnecting"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_7116c150
id: l-fca9f70a
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext.ts
---

Decided: in aux/packages/aux-node/src/browser_ext.ts createBrowserExt, track wasConnected/disconnectedAt (via o.now ?? Date.now, synced on onPane and status checks) and check b.list() for x-addon-reconnecting. While in the 60s reconnect window, panes.open waits OPEN_TAB_WAIT_MS (45s) instead of 8s, and asEdgeNotRunning/unavailable/notOpenedText return 'The Kheira add-on is reconnecting (it was just updated). Try again in a minute.' instead of 'Edge is not running'. Ruled out: adding a new option or flag. Watch out: x-addon-reconnecting in b.list() may be present even if wasConnected is false on this node, so panes.open passes reconnecting into openRealTab -> asEdgeNotRunning.
