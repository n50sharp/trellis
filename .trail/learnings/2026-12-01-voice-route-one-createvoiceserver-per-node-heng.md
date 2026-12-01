---
title: "Voice route: one createVoiceServer per node, mounted three ways"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_51ca8ee3
cost: { minutes: 11, tokens: 168031 }
id: l-39fb88a3
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/aux-node/src/wire_voice.test.ts
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/aux-node/src/wire_voice.ts
  - aux/packages/mission/src/voice/protocol.ts
  - aux/packages/mission/src/voice/server.test.ts
  - aux/packages/mission/src/voice/server.ts
  - aux/packages/mission/src/voice/engine.ts
---

Decided: mission/src/voice/server.ts createVoiceServer({authorize, packStatus, createEngine, idleMs}) owns the whole route (upgrade(), http(), close()); protocol.ts holds frames and limits. The overlord mounts it in aux-node/src/wire_voice.ts: http() goes into missions.ts http() chain (before wireUiOverlord, so no generic /mission/api catch-all can eat it) and the socket goes through overlordVoiceUpgrade, a module-level slot, because panes.ts mounts ONE canvas upgrade handler (browser extension first, then voice). A minion mounts the same server in minion_pages.ts after hostOk+originOk and routes status/assets through minionui/ui.ts handle(). No login (overlord) is answered with an E_UNAUTHENTICATED frame then close, not an HTTP 401, because a browser page cannot read a failed upgrade; the same goes for E_VOICE_OFF and E_BUSY. Ruled out: touching wire_ui_overlord.ts (another card owns it; not needed since missions.ts http() takes the routes) and changing acceptWebSocket in browserext/ws.ts. Watch out: UpgradeHandler is synchronous (canvas/src/server/index.ts), so the overlord check is sync and Host/Origin async checks only fit the minion path. The engine cannot abort a running tts(): interrupt sets a cancelled flag on the job so no pcm or said frame follows, and the next say waits for the engine to finish the old one. A say whose engine call ends without last=true gets an empty last pcm frame so the page never waits. Tests: node's strip-only TS refuses constructor parameter properties; the first websocket frame can arrive inside the upgrade head of a raw http.request client.
