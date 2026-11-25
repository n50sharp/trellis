---
title: gap needs_change via ledger
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_90914c50
cost: { minutes: 1, tokens: 52033 }
id: l-74b21fc0
scope: repo
status: active
src: agent
---

needs_change is appended as a task_blocked ledger event (task.blocked is M2O, overlord cannot send it); runner calls onGap AFTER inner.send so it lands after capability_gap; build task has no mission_id/app (mission hook needs an app and only gives pane tools); overlord assignee must be capability:<c>; minion comes from runner option node or tasks.get. gap/index.ts, runner/run.ts.
