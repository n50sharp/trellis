---
title: T172 rules API and diff
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_abd3d3f6
id: l-6d1ce2ca
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/rules/api.ts
---

In aux/packages/mission/src/rules/api.ts, handleRules collects policy_applied events from both local ledger.query (deps.queryLedger or call) and imported minion events via ledger.read (filter.imported=true), joining against fleet.status nodes so missing or older-hash nodes report on_latest=false. diffFiles in diff.ts diffs schema, policies, golden in fixed order using diffLines (LCS with common prefix/suffix trimming).
