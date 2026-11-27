---
title: "B1 fix: canvasBridge feeds minion page frames, guarded by a real-controller server test"
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_c814f8a1
cost: { minutes: 1, tokens: 1607 }
id: l-30e747ac
scope: repo
status: active
replaces: l-f042bea9
src: agent
touches:
  - "aux/packages/aux-node/src/panes.ts#canvasBridge"
  - aux/packages/pane/src/live/publish.ts
  - "aux/packages/aux-node/src/wire_ui_minion.ts#wireMinionPages"
  - aux/packages/canvas/src/server/stream.ts
---

Decided: the minion page canvas (127.0.0.1:4480) gets live.frame from LivePaneController.canvasBridge() (panes.ts), fed by a tap on SerialPublisher (pane/src/live/publish.ts); wireMinionPages (wire_ui_minion.ts) prefers it over SocketCoreBridge. Why: a minion core never allows live.subscribe(frame) and never loops a live.watch to itself; frames go to the overlord over NATS only. Ruled out: a Go-side minion loopback in core/internal/live/service.go (bigger; would make canvasBridge redundant). Watch out: an injected canvasCore (the older canvasRig in wire_ui_minion.test.ts) loops frames back and hides B1; the guard is test 'B1: the minion pages server streams live.frame ... (real controller, no canvasCore)', which fails if the canvasBridge ternary is reordered. The node id in the stream URL must equal fleet.status node_id (canvas/src/server/stream.ts). Needs an aux restart on the minion; no deploy from this card.
