---
title: "e2e009 tail: adopter skills dir and ledgered state drive"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_80d7d18e
cost: { minutes: 3, tokens: 73828 }
id: l-e23eede0
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_changes_minion.ts
  - aux/packages/mission/src/store/api.ts
---

Decided: startMinion (aux-node/src/fleet.ts) never passed skills to wireChangesMinion, so createSkillAdopter was never registered; now the adopter installs into the default agent home skills dir (resolveAgentHome(core, defaultAgent)/skills, the dir minion agents load), not the aux state dir (see the later rework learning). Mission state moves made by FindingsConsumer.drive (findings/consume.ts, store.setState, no event) are ledgered by Missions.ledgerStateChanges (mission/src/store/api.ts), called from applyEvent in aux-node/src/missions.ts. Ruled out: calling transition() there (from must equal current state, the store already moved) and editing consume.ts (not owned). Idempotency: durable table mission_state_ledgered keyed mission:cause_event:from>to in BASE_SQL (not a derived table, so a rebuild keeps it). Watch out: append happens before the key insert, so a crash between them can double one event.
