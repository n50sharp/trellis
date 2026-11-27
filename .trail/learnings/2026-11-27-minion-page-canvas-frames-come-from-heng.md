---
title: Minion page canvas frames come from the local pane controller
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_c814f8a1
cost: { minutes: 7, tokens: 83752 }
id: l-f042bea9
scope: repo
status: active
src: agent
touches:
  - core/internal/live/service.go
---

Cause of B1: a minion core's live.Service.Subscribe only allows live.watch/lease/input (roleKinds, core/internal/live/service.go), so SocketCoreBridge.subscribeLive(frame,...) on the minion page was rejected, and canvas publishWatch to the own node goes over NATS to the overlord, never to the local WatchTracker; frames go out over NATS too. Only overlord has publishLocal loopback. Decided (aux only, Go core not owned): LivePaneController.canvasBridge(from) in panes.ts is a CoreBridge: SerialPublisher.tap (pane/src/live/publish.ts) copies live.frame/overlay/withheld to local sinks (seq counted locally, from = node id), publishWatch calls each pane's WatchTracker.handle directly. wire_ui_minion.ts prefers w.panes.canvasBridge over SocketCoreBridge (kept as fallback). Test: panes.test.ts 'minion page canvas frames'. Watch out: the earlier injected-canvasCore test in wire_ui_minion.test.ts hid this because the fake core looped frames back; a Go-side fix (minion loopback) would make the bridge redundant. Needs an aux restart on the minion to take effect; no deploy from this card.
