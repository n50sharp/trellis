---
title: "ax37: lock toolsets in e2e009 v147Agent fixture"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_c078805d
id: l-e4004acc
scope: repo
status: active
src: agent
touches:
  - core/e2e/e2e009/move_test.go
---

Decided: added toolsets_locked = true (with comment) to v147Agent in core/e2e/e2e009/move_test.go:57-58 so TestE2E009AgentFoldersMove hash check does not trip over skills_home.ts upgradeOldToolsets adding default toolsets on agent part start. Ruled out: changing any test assertion or product upgrade logic (out of scope). Watch out: the LXD container case itself is NOT run here; orchestrator must rerun it after merge (only go vet was run locally).
