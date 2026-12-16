---
title: Pin add-on paths to paired extension id
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_c78d4e43
id: l-582047f5
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/mission/src/browserext/http.ts
  - aux/packages/mission/src/browserext/pairing_store.ts
  - aux/packages/mission/src/browserext/service.ts
---

Decided: store optional ext_id on PairingRecord in browserext/pairing_store.ts when POST /mission/api/browser/pair has a chrome-extension:// Origin, expose BrowserExtService.isExtensionOriginAllowed and BrowserExtHttp.isExtensionOriginAllowed, and check it in minion_pages.ts originOk and browserext/http.ts upgrade. Before first pairing (no ext_id recorded), any chrome-extension:// origin is allowed so initial pairing works; once paired, foreign chrome-extension:// origins get 403. Ruled out: hardcoding an extension id (breaks local/unpacked builds). Watch out: existing pairings without ext_id remain valid.
