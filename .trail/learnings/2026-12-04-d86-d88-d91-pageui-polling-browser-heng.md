---
title: "D86 D88 D91: pageui polling, browser_ext Close app, and live-only board panes"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_e6fd0036
id: l-4f5b2aeb
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/learn.mjs
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/minion-operate.test.mjs
  - aux/packages/mission/static/operate.mjs
---

Decided: (1) In aux/packages/mission/static/minion-operate.mjs, closable() now allows source browser_ext tabs, closeSelected() detaches via /mission/api/minion/close-app and tells the owner the tab stays open in Edge; in aux/packages/mission/static/operate.mjs, findPaneByKey() also searches state.minionPanes and onAppClose() reports the same detach note for browser_ext tabs. (2) In aux/packages/mission/static/learn.mjs, maybeRefreshApiStatus() throttles idle status polls to 15 s (idleStatusMs) unless a session is active/starting, and refreshMode/refreshApiStatus/pollRec skip when doc.visibilityState is hidden; minion-operate.mjs default pollMs is now 8000 (4 reqs/8s) and pollBrowserStatus in both pages skips hidden tabs. (3) In aux/packages/mission/static/operate.mjs, renderPanePickers() filters filterPanelPanes() output to livePaneIds (state.panes, ownerPanes, agentPanes, minionPanes) so finished kanban cards with closed panes never appear as dead picker entries. Ruled out: editing tabs-live.mjs or open-app.mjs because neither is in owns:. Watch out: minion-operate.test.mjs previously asserted browser_ext panes were non-closable and was updated for D88.
