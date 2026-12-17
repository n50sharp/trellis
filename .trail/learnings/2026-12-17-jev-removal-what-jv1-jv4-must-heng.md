---
title: "JEV removal: what jv1-jv4 must know"
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_bc81aa1a
cost: { minutes: 25, tokens: 293798 }
id: l-e95d06d2
scope: repo
status: active
src: agent
touches:
  - docs/v1.3.2/jv0-jev-inventory.md
  - core/internal/audit/audit.go
  - aux/packages/agent-runtime/src/fast_privacy.ts
  - aux/packages/mission/src/learn/health_guard.test.ts
  - core/internal/events/events_test.go
---

Decided: the fast_decision ledger kind can be deleted outright, no legacy kind. ledger.Writer.Append and Verify never check the kind and events.Valid has one production caller (core/internal/audit/audit.go:264); proven on Ryzen with the kind deleted from events.go and schema (old event still read, queried, verify=nil). The hermes-jev privacy port aux/packages/agent-runtime/src/fast_privacy.ts has no caller outside fast.ts:21 and goes with its notice. Ruled out: config migration code (aux.toml and models.toml ignore unknown keys; egress.toml refuses them but [profile.jev] uses only keys that stay). Watch out: aux/packages/mission/src/learn/health_guard.test.ts:13 imports aux-node fast_route.ts and mission/src/learn/skill_run.test.ts:256 pins wire_learn.ts:76, so jv1 needs those mission files and the mission suite; core/internal/events/events_test.go:181 references KindFastDecision besides the test at :290; keep the skill_run via value fast_route (old records). NOT done by this card: nothing is removed yet, the Ryzen [profile.jev] egress entry (agents *) and the Hermes cron kheira-jev-watch-record are untouched, and why the watch recorded nothing is not proven. Details: docs/v1.3.2/jv0-jev-inventory.md
