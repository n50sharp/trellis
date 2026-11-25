---
title: e2e009 S3 reads the capability_gap block from the ledger; the card may already be needs_change
author: Heng
date: 2026-11-25
branch: main
id: l-dee9909c
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/t080.test.ts
  - aux/packages/mission/src/runner/run.test.ts
  - aux/packages/mission/src/runner/run.ts
  - core/e2e/e2e009/scenarios_test.go
---

Decided: spec 011 scenario 6 has the overlord gap handler (aux mission/src/gap/index.ts onTaskBlocked, wired in aux-node missions.ts poll) re-block the waiting task needs_change right after the minion's capability_gap task_blocked, so the overlord card's block_reason flips within one poll. core/e2e/e2e009/scenarios_test.go s3Execute accepts needs_you with capability_gap, or needs_change once a task_blocked capability_gap with the need for the gap task is on the gap minion's (or overlord's) ledger. Added run.dumpEvidence: on a failed scenario it logs every node's aux.log tail, ledger kind counts and the overlord board (containers are gone after the run). Watch out: any new S3/S6 check on the card's block reason must allow the capability_gap -> needs_change sequence.
