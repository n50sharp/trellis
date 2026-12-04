---
title: D104 add-on tab app name follows the late page title; open a page while paired opens a new Edge tab
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_8af3a9f7
cost: { minutes: 11, tokens: 192773 }
id: l-06ceb120
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_d104.test.ts
  - aux/packages/browser-ext/src/background.ts
  - aux/packages/browser-ext/src/debugger_driver.ts
  - aux/packages/browser-ext/test/title_update.test.ts
  - aux/packages/mission/src/learn/apilearn.ts
  - aux/packages/mission/src/learn/app_name.test.ts
  - aux/packages/mission/src/learn/app_name.ts
  - aux/packages/mission/src/learn/index.ts
  - aux/packages/mission/src/learn/service.ts
---

Decided (B8/B5): the add-on's debugger_driver.ts onUpdated used to keep a late title only for itself, so the node (BrowserExtService tab_attached for a known tab = update) kept the address the tab had when attached. It now reports it (onTabUpdated -> background.ts sends tab_attached). appDisplayName got friendly:true for add-on tabs (siteName(): example.org -> Example, 127.0.0.1:47811 -> 'Local app on port 47811'), used by the ext app() in wire_learn.ts, which also remembers the snapshot 'Page:' title (extPageTitles). LearnService and ApiLearnService keep autoName (no owner-given name, an address-like given name counts as none) and re-read panes.app at save/finish time; wire_learn startWatchOnce passes app_name only when the owner gave one (AgentWatch.nameFixed, refreshAppName before the explore save). Decided (B9): the agent's pane_open had no way to open a real tab (real_browser was never set by the tool), so a paired add-on got a hidden Trellis pane or the agent navigated an attached tab and said Done. In browser_ext.ts panes().open a PLAIN agent open (only agentId/sessionId/url/viewport/canvas fields) of an http(s) address while paired now goes through openRealTab, is checked to be listed, and an add-on that cannot open throws notOpenedText ('could not open ... Nothing was opened'), never falls back to a Trellis pane. real_browser false is the way back to Kheira's own browser; the tool (tools/src/pane.ts) now has that argument and says pane_act navigate moves the current page. Ruled out: changing appDisplayName's host fallback for every pane (D74/D78 tests rely on it for non-add-on panes); falling back to a Trellis pane on the implicit path (the owner would not see it). Watch out: agent-runtime pane-host.ts (core proxy) does not forward real_browser, so a proxied agent cannot opt out yet (default real tab still works); the older R103 test now asserts real_browser false for the Trellis pane; the D102 check-up (refile saved skills) is a separate card and was not on this branch.
