---
title: "minion task intake: default agent + ledger-first task_* events"
author: Heng
date: 2026-11-25
branch: main
id: l-001ee0f1
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/fleet.ts
---

Rule: in aux-node fleet.ts startMinion, each task.claim/progress/result/blocked goes to the minion's own ledger as task_claimed/progress/result/blocked (with the mission_id taken from the task.assign) before fleet.send, because flow 6.2 puts work on the ledger first and docs/e2e009.md S2 reads task_claimed with mission_id from the minion ledger. Rule: a named-minion task.assign has no agent (dispatch/send.ts resolveAssignee), so startMinion fills [fleet] agent from aux.toml, else the first local agent; a TaskRunner without it refuses the task unknown_agent and overlord consume.ts drops that task.blocked because the run was never claimed. Watch out: the overlord's failed/skipped dispatch and consume refusals show only as 'fleet/missions' warnings in aux.log. Watch out: if ReplServer.Deliver ever feeds minion events into the overlord ledger, the overlord FleetTasks projection must not apply minion task_* events a second time.
