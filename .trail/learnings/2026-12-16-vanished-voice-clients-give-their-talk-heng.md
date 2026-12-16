---
title: Vanished voice clients give their Talk slot back
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_3696bf72
cost: { minutes: 6, tokens: 92043 }
id: l-27cff412
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/browserext/browserext.test.ts
  - aux/packages/mission/src/browserext/ws.test.ts
  - aux/packages/mission/src/voice/server.test.ts
  - aux/packages/mission/src/browserext/ws.ts
  - aux/packages/mission/src/browserext/service.ts
---

## Decided
- acceptWebSocket (aux/packages/mission/src/browserext/ws.ts) treats socket 'end' as close: node:http upgrade sockets are half-open, so a client FIN without a WS close frame emits only 'end'. After our own close frame 'end' is ignored; the linger timer owns the socket.
- sendClose uses socket.end(frame) and destroys after CLOSE_LINGER_MS (200 ms). onClose subscribers still run synchronously inside close(), so callers see closed === true at once.
- The voice server (voice/server.ts, pingMs / maxMissedPongs) pings held connections and closes with 1001 'idle'. Any bytes from the peer reset the count, not only a pong: a long utt frame cannot be interleaved with a pong while it uploads.
- ping/onActivity live on LiveWsConn (extends WsConn), because test fakes in mission and aux-node implement WsConn by hand.
## Tried and ruled out
- Testing the flush with a plain close on loopback: a small write reaches the kernel synchronously, so the old destroy() often passed. The tests cork the server socket first, which makes 'not flushed yet' deterministic.
## Watch out
- Keep the data listener attached after close (input is read and dropped). Destroying a socket with unread input sends a reset, and the peer loses the close frame.
- Only the voice server pings. The browser-extension session gets the FIN fix and the flush but has NO idle timeout: an extension whose network drops with no FIN keeps its pairing's one socket.
