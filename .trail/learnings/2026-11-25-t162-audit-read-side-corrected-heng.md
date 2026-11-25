---
title: T162 audit read side (corrected)
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_726e343a
cost: { minutes: 1, tokens: 936 }
id: l-a3db6e0a
scope: repo
status: active
replaces: l-62d0c479
src: agent
---

handleAudit in mission/src/trust/audit.ts pages ledger.query (limit 1000, stops at 5000 events) for local events and ledger.read (imported filter) for minion events; keeps mission events by payload mission_id, task ids (tasks.listIds port), pane ids learned from tagged events, stop_set/cleared by mission time window. head_seq comes from deps.head().seq, then verify.head_seq, else 0 (see l-af05abda); it is NOT max seq seen. Human actor guessed from principal prefix human|owner|user|admin or payload.actor_kind; adjust if real principal naming differs.
