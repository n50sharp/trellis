---
title: "R79: Watch me and Learn API on browser extension tab"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_a4e9a695
id: l-f0f76d23
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/r79_ext_learn.test.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/browser-ext/src/sidepanel_api.ts
  - aux/packages/browser-ext/static/sidepanel.css
  - aux/packages/browser-ext/static/sidepanel.html
  - aux/packages/browser-ext/test/learn_ext.test.ts
  - aux/packages/mission/src/browserext/http.ts
  - aux/packages/mission/src/browserext/service.ts
---

Decided: Added CDP Network.* capture (browser-ext/src/netcapture.ts using Web Crypto SHA-256 and secret masking) and Watch me page listener (Runtime.addBinding __trellisLearnRec + Page.addScriptToEvaluateOnNewDocument + Runtime.evaluate in debugger_driver.ts) over the extension WebSocket protocol, wired into wire_learn.ts (openCapture + LearnPanePort for browser_ext x-* panes). Side panel learn controls (sidepanel.ts, sidepanel_api.ts) call /mission/api/browser/learn/* (mission/src/browserext/http.ts) because minion_pages.ts only allows chrome-extension:// origin on /mission/api/browser/* and /mission/api/assist*, and share the node's RunApprovals and 10-min cap. Ruled out: calling /mission/api/learn/* directly from the side panel (403 for chrome-extension:// origin) or importing node:crypto in browser-ext (breaks MV3 bundle). Watch out: password-field values are masked at the source in the injected script (secret: true, empty text) and never sent over WS; tab detach or close must stop both active NetCapture and Watch me sessions.
