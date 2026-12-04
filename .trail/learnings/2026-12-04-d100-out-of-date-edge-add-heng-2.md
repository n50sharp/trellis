---
title: "D100: out-of-date Edge add-on notice on page and in chat"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_af5d1ada
id: l-98acbcc8
scope: repo
status: active
replaces: l-85c32ade
src: agent
touches:
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/src/assist/ext_update_chat.test.ts
  - aux/packages/mission/src/browserext/index.ts
  - aux/packages/mission/src/browserext/service.ts
---

Decided: BrowserExtService.status() in aux/packages/mission/src/browserext/service.ts returns current_ext_version alongside ext_version, and GET /mission/api/browser/status in http.ts adds download (/get/trellis-browser-ext.zip). Both static/minion-operate.mjs and static/operate.mjs poll /mission/api/browser/status on load and background poll and show #ext-update-banner via renderExtUpdateBanner when connected and ext_version !== current_ext_version. BrowserExtService registers itself via registerBrowserStatusSupplier in service.ts (cleared on close()), and createAssist in aux/packages/mission/src/assist/assist.ts falls back to getRegisteredBrowserStatus when deps.browserStatus is omitted, so the shipped node (wire_ui_overlord.ts) gets the extUpdateNotice in assistPrompt and on failed add-on paneAct without editing aux-node. BrowserExtService.act() also appends extUpdateMessage on action failures (preserving EXT_OUT_OF_DATE on timeout for D63). Ruled out: importing static/ext-update.mjs from minion-operate.mjs because aux-node minion_pages.ts whitelists minion static files (R64 test enforces this), so minion-operate.mjs inlines renderExtUpdateBanner. Watch out: the browser-ext side panel (aux/packages/browser-ext) is outside this card's owns: and was not edited.
