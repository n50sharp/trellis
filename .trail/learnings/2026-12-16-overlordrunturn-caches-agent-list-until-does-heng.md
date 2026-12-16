---
title: overlordRunTurn caches agent.list until does-not-exist
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_37a0b78c
id: l-d3afdc57
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_turns.test.ts
  - aux/packages/aux-node/src/wire_turns.ts
---

Decided: changed overlordRunTurn in aux/packages/aux-node/src/wire_turns.ts to default listCacheMs to Number.POSITIVE_INFINITY instead of AGENT_LIST_CACHE_MS (10_000), so listAgents is called once and kept until a turn or warm fails with 'does not exist' (isMissingAgent calls listAgents.forget()). Ruled out: removing shortCache altogether, because listAgents.forget() and opts.listCacheMs already use shortCache cleanly. Watch out: agent_list_ms is 0 on cached turns.
