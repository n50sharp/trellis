---
title: "Installed browser app: only a window told to be this app's is attached"
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_5968b54c
cost: { minutes: 6, tokens: 106833 }
id: l-c647fd17
scope: repo
status: active
replaces: l-9d6e2b48
src: agent
touches:
  - aux/packages/mission/src/openapp/browser_app.ts
  - aux/packages/mission/src/openapp/minion.ts
  - aux/packages/browser-ext/src/open_tab.ts
  - CHANGELOG.md
  - aux/packages/browser-ext/src/protocol.ts
  - aux/packages/mission/src/browserext/service.ts
  - aux/packages/browser-ext/src/debugger_driver.ts
---

Decided: the tab list of Edge/Chrome names no app id for an installed app window (chrome.tabs has no appId; a PWA is not a management extension), so the window is told by the app's START ADDRESS. The marker address the node hands the add-on (appWindowMarker in mission/src/openapp/auto.ts) now carries &start=<address>; attachAppWindow (browser-ext/src/open_tab.ts) keeps only app/popup windows on that site, prefers a new one, falls back to an already-open one of the same site, else throws E_NOT_FOUND. With no start address (a bare --app-id line has none; minion.ts and aux-node/minion_pages.ts pass the request's url when it carries one) it attaches only when exactly ONE new window opened; two new windows, or none new, are refused. Node side: openBrowserApp (mission/src/openapp/browser_app.ts) re-checks the pane's real url against startUrl (appWindowMatches); a mismatch, or E_NOT_FOUND from the add-on, answers with appWindowNotIdentified and attaches nothing. A wrong pane is released with service.releasePane (browserext/service.ts), which sends a new detach_tab message (handled by session_client onDetachTab -> driver.detachTab) and drops the pane at once, so nothing stays listed or debugger-attached. Ruled out: app_id/app_url fields on the pane (the add-on cannot read them, tests that invented them hid that the check never fired live); keeping the newest-app-window fallback; refusing every pane without identity on the node side (the add-on already refuses the ambiguous cases). Watch out: an installed app with no known start address and an app window already open that is not new is now refused (note says Kheira could not tell the window); to restore it the overlord should send the app's address as url with the --app-id line. Not tested on a live Edge.
