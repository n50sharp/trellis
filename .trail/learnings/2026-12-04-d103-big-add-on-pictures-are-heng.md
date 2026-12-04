---
title: "D103: big add-on pictures are shrunk at the add-on, node re-asks small as last resort, never kept local"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_c8342ace
cost: { minutes: 7, tokens: 100463 }
id: l-7084506b
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext_d103.test.ts
  - aux/packages/browser-ext/test/frameshrink.test.ts
  - aux/packages/browser-ext/src/debugger_driver.ts
  - aux/packages/browser-ext/test/r84.test.ts
---

Decided: D98 kept any picture over CORE_FRAME_MAX_BYTES (480 KiB) on the minion's own page, so a big or busy screen (3D globe) stopped updating the overlord. Now DebuggerTabDriver.handleScreencastFrame (browser-ext/src/debugger_driver.ts) re-encodes a frame over FRAME_MAX_CHARS (480 KiB as base64) with recompressJpeg(data, 60, FRAME_MAX_CHARS, {step:10, floor:20}): quality 60,50,40,30,20 then size x0.8 per step (aspect kept) until it fits. recompressJpeg got an optional 4th arg; with no options the D84 shot() behaviour is unchanged (15-point steps, floor 5/10). Node last resort in browser_ext.ts onFrame: a picture still over the cap is re-asked of the add-on with service.shot(paneId, SHOT_QUALITIES) (a small one-off picture, up to 100k chars) and that is published via toCore/reshoot; only when the add-on has no 'shot' cap or cannot answer does the big picture stay on the page (localFrame). Ruled out: re-encoding JPEG in node (no image library, no new dependency allowed); scaling the tab with CDP (D84: redraws the owner's tab). Watch out: a second big frame of a tab arriving while the first is being shrunk is skipped (this.shrinking), like one inside the 500 ms gap; the frame sizes w/h stay the tab's CSS size. An older add-on (no shot cap) still falls back to D98 local-only. Tests: browser-ext/test/frameshrink.test.ts, aux-node/src/browser_ext_d103.test.ts (no ts parameter properties in tests: node strips types only).
