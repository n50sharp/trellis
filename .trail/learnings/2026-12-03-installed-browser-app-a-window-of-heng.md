---
title: "Installed browser app: a window of another app is never attached"
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_5968b54c
cost: { minutes: 2, tokens: 59046 }
id: l-9d6e2b48
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/openapp/browser_app.test.ts
  - aux/packages/mission/src/openapp/browser_app.ts
---

Decided: openBrowserApp (aux/packages/mission/src/openapp/browser_app.ts) now checks the window the add-on answers with (appWindowMatches): app_id against the --app-id of the line, else the start address (startUrl) against the window's app_url or page url, same site. A mismatch lets go of the pane (optional detach hook) and answers with appWindowNotIdentified (auto.ts) instead of a pane; the app stays open. A window that reports nothing comparable is 'unknown' and is kept as before. Ruled out: refusing 'unknown' - the older add-on and the existing minion.test.ts stand-ins report no identity, so strict refusal would break every installed app until the add-on is updated. Watch out: the real 'newest app window' fallback is in browser-ext/src/open_tab.ts attachAppWindow (found ??= newest(appTabs)), which parses the app id from the marker but never uses it. Until that add-on reports app_id/app_url on the answer (and filters by app id), this check only catches a wrong window when the add-on tells who it is. Callers (minion.ts, aux-node/minion_pages.ts) do not yet pass detach or startUrl; wire them when the add-on side lands.
