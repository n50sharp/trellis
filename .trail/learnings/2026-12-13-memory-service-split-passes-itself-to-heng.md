---
title: Memory service split passes itself to its function files
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_d4f3a335
cost: { minutes: 16, tokens: 174862 }
id: l-ef80af5e
scope: repo
status: active
replaces: l-ea1d6458
src: agent
touches:
  - aux/packages/aux-node/tsconfig.json
  - aux/packages/aux-node/src/memory_manage.ts
---

## Decided
- MemoryService (aux-node/src/memory.ts) keeps the DB handle, the sync loop, recall and remember. Every other bus method is a one-line delegation to a function in memory_history.ts, memory_manage.ts, memory_skill_health.ts or memory_sleep.ts, which takes the service itself. A separate deps interface was dropped: review found the split had grown the code instead of shrinking it.
- Bus method names map to service methods in two tables (AGENT_BUS, BACKGROUND_BUS). MEMORY_BUS_METHODS and MEMORY_BACKGROUND_METHODS are their keys, so add a method in the table only.
- The four files never import background.ts: they call inUse() and ownerQueue() on the service, which read nodeBackground() at call time because the background hub is attached after MemoryService.open.
- The param checks, actingFor, appendDeps and isAgentName live in memory_history.ts, so the four files take only types from memory.ts.

## Tried and ruled out
- Passing the background queue in as a new MemoryServiceOptions field: a new option, and the hub does not exist yet when api.ts opens the service.
- Keeping the param checks in memory.ts: the four files would import values back from it, a cycle.

## Watch out
- node --test strips types without checking them, and this repo ships no TypeScript compiler. Type-check moved code with a tsc installed outside the repo (-p aux/packages/aux-node/tsconfig.json) and compare the error list with the one before the change: there are many old errors.
- memory.test.ts pins one reply per bus method as exact JSON, so changing a reply's key order also fails it.
