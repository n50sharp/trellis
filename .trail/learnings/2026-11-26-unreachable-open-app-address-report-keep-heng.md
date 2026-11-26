---
title: "Unreachable Open app address: report, keep pane, show reason"
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_d6dd7916
cost: { minutes: 1, tokens: 1974 }
id: l-fe87a6bb
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/controller/pane.ts
---

Decided: PaneController.open (aux/packages/pane/src/controller/pane.ts) swallowed Page.navigate with .catch(() => {}) and reported success, so a machine that could not resolve or reach the address showed a blank white pane the owner read as 'wrong app'. The fix reads errorText (a navigate timeout maps to ERR_TIMED_OUT), builds '<minion> could not reach host:port (reason)' with netErrorMessage, throws PaneControlError E_UNREACHABLE carrying .paneId, keeps the pane open and marks it (PaneInfo.nav_error, overlay items nav_error and nav_ok). Later navigations: frameNavigated with chrome-error:// or unreachableUrl raises nav_error, a good one clears it. The error travels minion.ts (error.pane_id), service.ts failure(), the api.ts 502 body, open-app.mjs onFailed, operate.mjs onAppFailed, which gives the canvas iframe ?nav_error=<msg> (embedCanvasHref); canvas lib/nav-error.mjs draws the overlay and Try again (postMessage trellis-canvas-retry, operate retryFailedApp closes the pane and resubmits). Ruled out: waiting on Page.loadEventFired, because navigate answers errorText for net errors and a slow page is not a failure. Watch out: OverlayPublisher.navError and navOk (live/overlay.ts) reach the canvas only when aux-node/src/panes.ts publishOverlay forwards those kinds (it forwards action, action_update, lease) and LivePaneController.open attaches live from err.paneId when open throws; the ?nav_error= URL carries the message without that wiring.
