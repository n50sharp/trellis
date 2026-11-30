---
title: D36 overlord picture of an extension tab asks the extension for a stepped-quality shot
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_e14dbaab
cost: { minutes: 9, tokens: 126005 }
id: l-92af7940
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/aux-node/src/fleet_panes.ts
  - aux/packages/browser-ext/src/protocol.ts
  - aux/packages/browser-ext/src/session_client.ts
  - aux/packages/browser-ext/src/debugger_driver.ts
  - aux/packages/mission/src/browserext/service.ts
  - aux/packages/browser-ext/test/driver.test.ts
  - aux/packages/aux-node/src/wire_ui_minion.test.ts
---

Decided: the extension screencast (JPEG q60 1280x800) is 105-175k base64 chars on real pages, over SHOT_MAX_CHARS 100k, so browser_ext.ts shot() skipped every frame. Now the minion asks the extension for a one-off Page.captureScreenshot (new node->ext message type 'shot' with quality, answered by 'shot_result'; DebuggerTabDriver.shot, BrowserExtService.shot) and steps SHOT_QUALITIES 40/25/12 until it fits, like CDP panes. The live screencast quality is untouched. Capability negotiation: the extension says caps:['shot'] in hello; service.canShot(pane) is false for an older extension, which is NOT asked (a ws that ignores unknown messages would hang 30 s) and keeps the D34 behaviour (fitting live frame, else waiting). That is also why the old wire_ui_minion D34 tests (not owned, a fake ext with no hello) stay green. capturePane additionally refuses any extShot result over SHOT_MAX_CHARS. Ruled out: a second periodic small frame from the extension (constant extra capture cost), lowering the screencast quality (card forbids it), editing wire_ui_minion.ts to pass a quality (not owned; shot(id) does the stepping inside the wiring). Watch out: real frame sizes measured at 1280x800: Wikipedia q60 139,972 / q40 110,608 / q25 86,012 / q12 55,740; q40 often does not fit, q25 usually does. Tests use real JPEG fixtures in browser-ext/test/fixtures (rendered by headless Chrome), not a stub; the service drops frames closer than 500 ms apart, so tests that send two frames must wait. Driver shot caps via clip scale to 1280x800 CSS px so a 4K window does not exceed the limit even at q12.
