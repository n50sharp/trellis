---
title: "D98: one lost picture is not a dropped add-on link; pictures over the core's 512 KiB cap stay local"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_83d95c33
cost: { minutes: 15, tokens: 163890 }
id: l-253d8a26
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext_d98.test.ts
  - aux/packages/aux-node/src/panes_d86.test.ts
  - aux/packages/aux-node/src/panes_d98.test.ts
  - core/internal/api/live.go
  - core/internal/api/api.go
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/aux-node/src/browser_ext.test.ts
---

Decided: the 'frame: read EPIPE' then 'is back' every 30 s to 5 min came from browser_ext.ts treating the FIRST failed publish as the link going down (linkFailed), which also put frames on the 2 s probe and cut the live picture. Now LINK_DOWN_AFTER=3 failures in a row on the connection itself make 'down'; a 4xx answer from the core (message 'live.publish failed (4xx)') counts as the link working; a picture over CORE_FRAME_MAX_BYTES (480 KiB) is shown to the page only (localFrame) and never sent. Likely real trigger: BrowserExtService lets frames up to FRAME_MAX_BYTES 1.5 MB through but core/internal/api/live.go reads only 512 KiB, answers 400 early and closes mid-body, so the client sees EPIPE twice (D86 retry too) = 'down' until the next probe. SocketCoreApi.publish (panes.ts) now refuses a body over 512 KiB locally (E_BAD_REQUEST, 'failed (400)') and tries up to 3 times (waits 30/120 ms) on EPIPE/ECONNRESET/EBUSY (a busy Windows named pipe). Ruled out: throttling frames to the core, because the service already passes one frame per 500 ms per tab (FRAME_MIN_GAP_MS), so connection rate is about 2/s; a persistent socket (ledger.append not safe to retry, unchanged from D86). Watch out: effibit01 (Windows named pipe) was not reachable, so the exact drop there is inferred from code, not seen; if drops persist, look at core accept/pipe-instance handling (core/internal/api/api.go serve loop). 'read EPIPE' on a write is how libuv reports a failed queued write. New test seam: createBrowserExt option now (the service clock); tests: browser_ext_d98.test.ts, panes_d98.test.ts.
