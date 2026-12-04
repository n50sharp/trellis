---
title: "D86 D88 D91: pageui polling, browser_ext Close app, and node detach"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_e6fd0036
id: l-0ef2e995
scope: repo
status: active
replaces: l-35421a65
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/aux-node/src/browser_ext_d80.test.ts
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/learn.mjs
---

Decided: (1) In aux/packages/mission/static/minion-operate.mjs, closable() allows source browser_ext tabs and closeSelected() sends POST /mission/api/minion/close-app and checks res.ok before reporting that the tab detached (stays open in Edge); in aux/packages/mission/static/operate.mjs, findPaneByKey() also searches state.minionPanes and onAppClose() uses postCloseApp(). On the node, aux/packages/aux-node/src/browser_ext.ts panes() proxy own object now defines close(paneId, reason) which calls service.releasePane(paneId) for service.isExtId(paneId) (sending detach_tab and dropping the tab from BrowserExtService) and forwards other ids to base.close(paneId, reason). (2) In aux/packages/mission/static/learn.mjs, maybeRefreshApiStatus() throttles idle status polls to 15 s (idleStatusMs) unless a session is active/starting, and refreshMode/refreshApiStatus/pollRec skip when doc.visibilityState is hidden; minion-operate.mjs default pollMs is 8000 and pollBrowserStatus in both pages skips hidden tabs. (3) In aux/packages/mission/static/operate.mjs, renderPanePickers() filters filterPanelPanes() output to livePaneIds so finished kanban cards with closed panes never appear as dead picker entries. Ruled out: editing tabs-live.mjs or open-app.mjs because neither is in owns:. Watch out: minion-operate.test.mjs previously asserted browser_ext panes were non-closable and was updated for D88; browser_ext.ts panes() proxy overrides must stay on own/overrides rather than base.
