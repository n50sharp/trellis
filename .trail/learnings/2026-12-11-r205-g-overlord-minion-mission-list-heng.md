---
title: R205-G overlord minion mission list and Supervisor two-mission e2e
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_d8df7b3e
id: l-d02baa82
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/r205g_minion_missions.test.mjs
  - aux/packages/mission/static/operate.mjs
---

Decided: in aux/packages/mission/static/operate.mjs, added missionsForMachine() and rendered .canvas-source-mission rows inside each machine's .canvas-source-group in #canvas-source-list, calling chooseMission(id, 'picker') to switch both the page and Talk to to that mission's chat. Ruled out: adding a new drawer tab in mountDrawerTabs() because operate.test.mjs pins drawerTabs().ids to [alerts, audit, findings, rules]. Watch out: TaskRunner completion emits task.result (not task.complete); mid-step steering in Supervisor mode goes to steerTurn on mission:<id> without appending a separate chat message to the ledger.
