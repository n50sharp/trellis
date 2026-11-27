---
title: Ticket address from Origin
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_67ea0d28
cost: { minutes: 1, tokens: 33402 }
id: l-11cabd22
scope: repo
status: active
src: agent
---

browserext/http.ts nodeAddress now prefers the request Origin: the core /mission/ front door rewrites Host to 'canvas' and sets no X-Forwarded-*. operate.mjs also falls back to location.origin when the address is http://canvas. Frame cap is >=500 ms (2 fps) in service.ts FRAME_MIN_GAP_MS. Watch out: the front door's same-origin gate still 403s chrome-extension:// origins on pair/WS; that needs the reserved core change.
