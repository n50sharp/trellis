---
title: Pane open waits for load; task end closes task panes
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_fc4168fa
cost: { minutes: 5, tokens: 58441 }
id: l-34ed2cd3
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_services.ts
  - aux/packages/pane/src/controller/pane.ts
---

Pane.open (pane/src/controller/pane.ts) arms page.waitForEvent(Page.loadEventFired, 10s cap) BEFORE Page.navigate and awaits it before the first freshSnapshot; a timeout is swallowed so a never-loading page still gets a snapshot. PaneController.closeForTask(taskId) closes panes stamped task_id except stamp.source=owner_open_app. paneAppHost (aux-node/src/wire_services.ts) keeps task->origin->pane map: reuses the task's pane per origin, and close(pane_id) at task end closes all host panes plus closeForTask for agent-opened pane_open panes. Watch out: aux-node main.ts spawn tests (node.test.ts/api.test.ts READY/exit-3) are timing-flaky under the parallel full run and fail on the base commit too; they pass alone. fake.ts gained holdLoad/releaseLoad for slow-page tests.
