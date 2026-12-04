---
title: "D92: page canvas of a minion must not depend on the core link or on a node-id spelling"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_c48f576e
cost: { minutes: 9, tokens: 188268 }
id: l-b608be45
scope: repo
status: active
src: agent
touches:
  - aux/packages/canvas/src/server/replay_d92.test.ts
  - aux/packages/aux-node/src/panes_d92.test.ts
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/canvas/src/server/stream.ts
  - aux/packages/canvas/src/server/index.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/pane/src/live/publish.ts
---

Decided: the minion page canvas (wire_ui_minion.ts wireMinionPages -> createCanvasRoutes) now is a single-node canvas (option singleNode): the node part of /canvas/<node>/<pane>/stream is not a key, frames match the pane id only, and one remembered node id (localId, kept once fleet.status said it, never back to 'local') feeds both the pane list and the frame feed. PaneOverlayCache keeps the newest live.frame per pane (lastFrame) and ViewerRegistry.openStream replays it at once to a stream that opens later (a page reload no longer waits for the next frame). browser_ext.ts onFrame hands every add-on frame to the publisher tap (localFrame) when the core link is down (D86 probe window) or the last frame of that pane is still unanswered (framesInFlight), so the page canvas never waits on the core; only the core publish is throttled, as D86 wanted. panes.ts SocketCoreApi: live.publish has a timeout (publishTimeoutMs, default 8 s, ETIMEDOUT) and connectLive(kinds, retry) schedules the next try when a reconnect try fails (before, one failed try after a live.subscribe close ended the subscription for good). Ruled out: changing the overlord picture path (/mission/api/minion-panes/frame, D84 no redraw of the owner's tab) and the page's app.mjs. Could not reproduce the exact live trace on effibit01 (no remote access allowed); the cause chain above is from the code: a stream that matches by node name delivers nothing when fleet.status failed during the link drop and the list said 'local' while frames carried the real id, plus no replay and the serial publisher chain (SerialPublisher.tap runs only when the earlier publish of that pane+kind settled). Watch out: SerialPublisher.tap fires inside the serial chain, so anything that must reach the local page while the core is slow has to call publisher.tap itself (localFrame) and not queue behind publish; singleNode must stay off for the overlord canvas (many nodes). Tests: aux-node/src/panes_d92.test.ts (real minion page server, add-on over a real WebSocket, EPIPE and silent core), canvas/src/server/replay_d92.test.ts.
