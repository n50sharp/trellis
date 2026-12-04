---
title: "D86 D88 D91: pageui polling, browser_ext Close app, and node detach gap"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_e6fd0036
id: l-35421a65
scope: repo
status: active
replaces: l-4f5b2aeb
src: agent
touches:
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/v104-pageui.test.mjs
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/learn.mjs
  - aux/packages/aux-node/src/browser_ext.ts
---

Decided: (1) In aux/packages/mission/static/minion-operate.mjs, closable() allows source browser_ext tabs and closeSelected() only sends POST /mission/api/minion/close-app and checks res.ok before reporting that the tab detached (stays open in Edge); in aux/packages/mission/static/operate.mjs, findPaneByKey() also searches state.minionPanes and onAppClose() uses postCloseApp(). (2) In aux/packages/mission/static/learn.mjs, maybeRefreshApiStatus() throttles idle status polls to 15 s (idleStatusMs) unless a session is active/starting, and refreshMode/refreshApiStatus/pollRec skip when doc.visibilityState is hidden; minion-operate.mjs default pollMs is 8000 and pollBrowserStatus in both pages skips hidden tabs. (3) In aux/packages/mission/static/operate.mjs, renderPanePickers() filters filterPanelPanes() output to livePaneIds so finished kanban cards with closed panes never appear as dead picker entries. Ruled out: editing aux/packages/aux-node/src/browser_ext.ts because it is outside this card's owns:. Watch out: on a real node, close-app is currently a no-op for browser_ext x-* panes because aux/packages/aux-node/src/browser_ext.ts panes() proxy own object has no close method routing isExtId(paneId) to BrowserExtService.releasePane(paneId), so it falls through to PaneController.close() and returns silently; requires widening owns or a node card.
