---
title: "D100: out-of-date Edge add-on notice on page and in chat"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_af5d1ada
id: l-85c32ade
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/src/browserext/http.ts
  - aux/packages/mission/src/browserext/service.ts
  - aux/packages/mission/static/minion-operate.css
  - aux/packages/mission/static/minion-operate.html
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/operate.css
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/operate.mjs
---

Decided: BrowserExtService.status() in aux/packages/mission/src/browserext/service.ts returns current_ext_version alongside ext_version, and GET /mission/api/browser/status in http.ts adds download (/get/trellis-browser-ext.zip). Both static/minion-operate.mjs and static/operate.mjs now poll /mission/api/browser/status on load and background poll (not just inside the Connect my browser dialog) and show #ext-update-banner via renderExtUpdateBanner when connected and ext_version !== current_ext_version. In aux/packages/mission/src/assist/assist.ts, AssistDeps.browserStatus injects extUpdateNotice into assistPrompt and appends it when a browser add-on paneAct fails; BrowserExtService.act() also appends extUpdateMessage on action failures (preserving EXT_OUT_OF_DATE on timeout for D63). Ruled out: importing static/ext-update.mjs from minion-operate.mjs because aux-node minion_pages.ts whitelists minion static files (R64 test enforces this), so minion-operate.mjs inlines renderExtUpdateBanner. Watch out: the browser-ext side panel (aux/packages/browser-ext) and wiring browserStatus into createAssist in aux-node (wire_ui_overlord.ts) are outside this card's owns: and were not edited.
