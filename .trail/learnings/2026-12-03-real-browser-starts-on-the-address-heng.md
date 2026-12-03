---
title: Real browser starts on the address; add-on pairing is kept on disk for 7 idle days
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_78770284
cost: { minutes: 17, tokens: 258852 }
id: l-6222566f
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext.test.ts
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/browser-ext/src/background.ts
  - aux/packages/browser-ext/src/open_tab.test.ts
  - aux/packages/browser-ext/src/open_tab.ts
  - aux/packages/browser-ext/src/session_client.test.ts
  - aux/packages/browser-ext/src/session_client.ts
  - aux/packages/browser-ext/static/manifest.json
  - aux/packages/mission/src/browserext/browserext.test.ts
  - aux/packages/mission/src/browserext/service.ts
---

Decided (D67): when Open app has to start Edge/Chrome, startRealBrowser (aux-node/src/browser_ext.ts) starts the browser's own program file (msedge.exe / chrome.exe, found by file check in Program Files) through the desktop launcher with the address as a start argument, then BrowserExtService.openTab sends attach_tab (found by address in the add-on, browser-ext/src/open_tab.ts attachExistingTab) instead of open_tab, so there is never an empty page or a second tab. The launcher says it worked with {started_on_address:true}; anything else (not Windows, no program file, program refused) keeps the old by-name start and open_tab. Extra launch arguments go through NodeDesktop.launch(name,{args}) / launchDesktopApp, only for a full program path (the 300-char name limit would cut real addresses). Decided (D64): pairings live in <stateDir>/browser-pairing.json (mission/src/browserext/pairing_store.ts): sid + SHA-256 of the session token + last_seen, mode 0600, written via temp+rename. The service loads them as dormant sessions and promotes one when the add-on presents the token whose hash matches; the sessions map stays keyed by token (mission/src/browserext/open_tab.test.ts reads it). A pairing ends only on unpair (service.unpair(), or the add-on's {type:unpair} message sent by session_client.unpair() when the owner disconnects in the add-on) or 7 days after the browser was last connected/active (SESSION_IDLE_TTL_MS, sliding; touch() on every message, disk write at most hourly). Tried and ruled out: re-pairing on every start (that was the bug); keying sessions by hash (breaks the existing open_tab test); an http /unpair route (http.ts is outside this card). Watch out: Service.close() must keep pairings (resumable end), only unpair clears them; a pairing that never connected must NOT be renewed on close (touch only when a socket was bound); createBrowserExt defaults to resolveAuxStateDir() because panes.ts does not pass its stateDir yet (follow-up: pass ctx.stateDir there); the add-on no longer drops a saved pairing by its own clock (background.ts restoreSession), the node decides.
