---
title: R107 browser apps on a minion always use the real browser with the add-on
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_db0b8b09
cost: { minutes: 10, tokens: 230769 }
id: l-8e03504a
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/browser-ext/src/open_tab.ts
  - aux/packages/mission/src/browserext/service.ts
  - aux/packages/browser-ext/src/debugger_driver.ts
  - aux/packages/browser-ext/src/session_client.ts
  - aux/packages/browser-ext/src/open_tab.test.ts
  - aux/packages/mission/src/openapp/minion.ts
  - aux/packages/mission/src/openapp/service.ts
  - aux/packages/mission/static/open-app.mjs
---

Decided: a line that starts a known browser with --app-id=<id>, --app=URL or an address is a BROWSER APP (browserAppLine in mission/src/openapp/auto.ts and static/open-app.mjs). On a minion it ignores the real-browser box: URL lines are sent as real_browser true (service.ts mode, minion.ts, minion_pages.ts handleMinionOpenApp); a plain address still follows the box (R103). An --app-id line has no address, so openBrowserApp (openapp/browser_app.ts) starts the line as given through the desktop helper, then asks the add-on to attach the app window opened after the launch. How: BrowserExtWiring.attachApp (aux-node/browser_ext.ts) calls service.openTab with a marker address https://kheira-app-window.invalid/attach?since=<ms>&app=<id> (appWindowMarker), and the add-on (browser-ext open_tab.ts attachAppWindow, wired in background.ts for open_tab and attach_tab) attaches the newest tab in an app/popup window created after since instead of opening a tab. If the add-on is not paired or does not answer, the app stays open and the answer carries a plain note (appNotReachableNotSetUp / appNotReachableNoAnswer); the Open app box shows 'Opens in your browser with the add-on' (BROWSER_APP_NOTE) and no tick box for such a line on a minion. Ruled out: editing BrowserExtService/protocol (not ours, and the older add-ons would have broken); auto-attaching every app window in the add-on (would attach the owner's windows without being asked); matching the tab by address (an installed app line has none). Watch out: the marker host is duplicated in auto.ts and open_tab.ts (browser-ext has no shared import); an add-on without this change would open a junk tab on the marker host, so attachApp checks the returned pane url and says the add-on is older; the app-window detection uses tabs.query windowType app then popup and was tested with fakes only, not a live Edge; the main machine (overlord) keeps its old behaviour for these lines. The service retries open_tab after attach_tab E_NOT_FOUND, so a missing window waits twice (about 12 s); msedge_proxy.exe (what the Start-menu shortcut of an installed Edge app runs) is now a known browser file name.
