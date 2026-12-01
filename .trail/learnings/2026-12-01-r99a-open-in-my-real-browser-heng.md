---
title: "R99a open in my real browser: openTab, resumable pairing"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_31d25656
cost: { minutes: 7, tokens: 155550 }
id: l-b64603b8
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/browserext/browserext.test.ts
  - aux/packages/mission/src/browserext/open_tab.test.ts
  - aux/packages/mission/src/browserext/service.ts
  - aux/packages/browser-ext/src/background.ts
  - aux/packages/browser-ext/src/debugger_driver.ts
  - aux/packages/browser-ext/src/index.ts
  - aux/packages/browser-ext/src/open_tab.ts
  - aux/packages/browser-ext/src/protocol.ts
  - aux/packages/browser-ext/src/session_client.ts
  - aux/packages/browser-ext/static/manifest.json
---

Decided: the node asks the paired extension to open a tab (open_tab / open_tab_result, hello cap 'open_tab'; browser-ext/src/open_tab.ts openRealTab creates an active tab, waits up to 15 s for load, then DebuggerTabDriver.attachTab so tab_attached goes out as for a hand attach). BrowserExtService.openTab(url,{launchBrowser,waitMs}) in mission/browserext/service.ts: connected open_tab session -> ask at once; none -> launchBrowser() once, then wait 45 s for a hello with the cap (event-driven via waiters set, not polling); an older extension (hello without the cap) gets 'Update the Trellis browser add-on' and no launch. aux-node/browser_ext.ts startRealBrowser starts 'Microsoft Edge' then 'Google Chrome' through nodeDesktop().launch (R81/R98); no desktop or no browser -> 'No desktop browser on this machine'; uia_no_window counts as started. The wiring object (nodeBrowserExt()) is what both overlord and minion Open app routes call; panes.ts is not edited, so the desktop is read by a lazy import of panes.ts (it imports browser_ext.ts; a static import would be a cycle). Tried and ruled out: keeping 'a session ends when its socket closes' - then a restarted browser reconnects with a deleted token, is refused, and the launch-then-wait path can never succeed after the first browser close. Now endSession(s,reason,true) drops tabs and requests but keeps the session (token) until its own 12 h expiry; the old test that asserted the token does not reopen was changed. Watch out: pairing still expires after 12 h (SESSION_TTL_MS), so 'pair once' means once per 12 h until that is lengthened (not done here, a security call for the owner). The real manifest is browser-ext/static/manifest.json (no manifest.json at the package root); its version is stamped by scripts/build.mjs --version, static value set to 0.11.4. No route/UI here (card ui).
