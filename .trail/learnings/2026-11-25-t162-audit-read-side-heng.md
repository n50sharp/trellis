---
title: T162 audit read side
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_726e343a
cost: { minutes: 3, tokens: 52771 }
id: l-62d0c479
scope: repo
status: active
src: agent
---

handleAudit in mission/src/trust/audit.ts pages ledger.query (limit 1000, stops at 5000 events), keeps mission events by payload mission_id, task ids (tasks.listIds port, optional), pane ids learned from mission-tagged events, stop_set/cleared by mission time window (missions.get port, optional). ledger.verify has no head_seq, so head_seq falls back to max seq seen. Human actor guessed from principal prefix human|owner|user|admin or payload.actor_kind; adjust if the real principal naming differs.
