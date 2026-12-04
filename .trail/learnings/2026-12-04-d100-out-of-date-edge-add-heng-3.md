---
title: "D100: out-of-date Edge add-on notice on page, in chat, and node wiring"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_af5d1ada
id: l-73d6c540
scope: repo
status: active
replaces: l-98acbcc8
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/mission/src/browserext/http.ts
  - aux/packages/mission/src/browserext/index.ts
  - aux/packages/mission/src/browserext/service.ts
  - aux/packages/mission/src/assist/assist.ts
---

Decided: BrowserExtService.status() in aux/packages/mission/src/browserext/service.ts returns current_ext_version alongside ext_version and registers a status supplier via registerBrowserStatusSupplier; GET /mission/api/browser/status in http.ts adds download (/get/trellis-browser-ext.zip) and BrowserExtHttp exposes status(). Both static/minion-operate.mjs and static/operate.mjs poll /mission/api/browser/status on load and background poll and show #ext-update-banner via renderExtUpdateBanner when connected and ext_version !== current_ext_version. In aux/packages/mission/src/assist/assist.ts, AssistDeps.browserStatus (defaulting to getRegisteredBrowserStatus) injects extUpdateNotice into assistPrompt and appends it when a browser add-on paneAct fails. Production wiring: aux/packages/aux-node/src/wire_ui_overlord.ts passes browserStatus (deps.browserStatus ?? getRegisteredBrowserStatus) into createAssist, and aux/packages/aux-node/src/wire_ui_minion.ts passes browserStatus (w.browserExt?.status or getRegisteredBrowserStatus) into createMinionChat, injecting the notice into ownerTurn and appending it when a turn report failed. Ruled out: importing static/ext-update.mjs from minion-operate.mjs because aux-node minion_pages.ts whitelists minion static files (R64 test enforces this), so minion-operate.mjs inlines renderExtUpdateBanner. Watch out: the browser-ext side panel (aux/packages/browser-ext) is outside this card's owns: and was not edited.
