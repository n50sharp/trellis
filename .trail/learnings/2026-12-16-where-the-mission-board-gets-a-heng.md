---
title: "Where the mission board gets a card's gate marks"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_e3abaed5
cost: { minutes: 7, tokens: 120367 }
id: l-a287ad82
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/kanban.mjs
  - aux/packages/mission/src/kanban/project.ts
  - aux/packages/mission/src/kanban/project.test.ts
  - aux/packages/mission/src/ui/kanban.static.test.ts
  - aux/packages/mission/static/kanban.test.mjs
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/card/accept.ts
---

## Decided
- KanbanProjection (aux/packages/mission/src/kanban/project.ts) reads a card task from its task_assigned body with cardOfBody and its gate verdicts from task_result.report with reportOf, both from card/accept.ts, so the board and the overlord's accept lane parse a card and a report the same way.
- Only the outcome review result carries the report (fleet.ts cardReportQueue, remote minion and n-local alike). accepted, done and returned carry none, so the marks stay until task_assigned op assign (the re-send) clears them.
- waits_for is worked out when the board is read, from the parents' current column, not stored. There is no ledger event for the queue promoting a child from todo to ready, so a stored value would go stale.

## Tried and ruled out
- Moving a child to Assigned or relabelling it ready when its parent is accepted: the column map is unchanged, and the child moves on its own task_claimed.

## Watch out
- A child whose parents are all done still has state todo in this projection (only waits_for disappears). Do not read state todo as 'still waiting'.
- @trellis/mission runs static/**/*.test.mjs as well as src/**/*.test.ts, so kanban.test.mjs runs twice: once by the glob and once through src/ui/kanban.static.test.ts.
- Not done: drag and drop, the Plan columns in operate-panes.mjs, and no browser check of the chips on a real board.
