---
title: "Minion browser extension pairing, origin check, and existing canvas picker"
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_4cdc37de
id: l-ae530cf0
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/minion_pages.test.ts
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/browser-ext/src/protocol.ts
  - aux/packages/browser-ext/test/pairing_session.test.ts
  - aux/packages/mission/src/browserext/http.ts
  - aux/packages/mission/static/minion-operate.html
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/minion-operate.test.mjs
---

In aux/packages/aux-node/src/minion_pages.ts, originOk(req, pathname) runs on all HTTP methods and WebSocket upgrades, allowing chrome-extension:// origins only for /mission/api/browser/*, /mission/api/assist, and /mission/api/assist/* while keeping same-origin loopback elsewhere. Added GET /get/trellis-browser-ext.zip and merged BrowserExtHttp.list() (aux/packages/mission/src/browserext/http.ts) into GET /mission/api/minion/panes and GET /canvas/api/panes so attached tabs appear in the existing Main Canvas #pane-picker without a second picker. In aux/packages/mission/static/minion-operate.html/.mjs, added the Menu -> Connect my browser... dialog (using existing .browser-* CSS in minion-operate.css) and marked browser_ext panes non-closable in #pane-picker. Updated aux/packages/browser-ext/src/protocol.ts normalizeNodeOrigin to accept bare 127.0.0.1/localhost addresses. In minion_pages.test.ts, pass a fallback extZipPath when dist/trellis-browser-ext.zip has not been built yet so clean-checkout test runs pass regardless of package test order.
