---
title: Memory service is one class plus four function files
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_d4f3a335
cost: { minutes: 18, tokens: 225525 }
id: l-ea1d6458
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/memory.test.ts
  - aux/packages/aux-node/src/memory.ts
---

## Decided
- MemoryService (aux-node/src/memory.ts) keeps the DB handle, the sync loop, recall and remember. Every other bus method is a one-line delegation to a plain function in memory_history.ts, memory_manage.ts, memory_skill_health.ts or memory_sleep.ts, each handed MemoryDeps (declared in memory_history.ts).
- The four files never import background.ts: memory.ts hands them inUse() and ownerQueue() through MemoryDeps. Both read nodeBackground() at call time, because the background hub is attached after MemoryService.open.
- The param checks and actingFor live in memory_history.ts (memory.ts re-exports actingFor and BACKGROUND_WRITER), so the four files import from it and only import types from memory.ts.

## Tried and ruled out
- Passing the queue in as a new MemoryServiceOptions field: it would be a new option, and the hub does not exist yet when api.ts opens the service.
- Keeping the param checks in memory.ts: the four files would then import values back from it, a cycle.

## Watch out
- node --test strips types without checking them. A local `const nowIso = nowIso(d)` passed syntax checks and would only fail at run time; the helper is isoNow() for that reason. Type-check after moving code here.
- memory.test.ts pins one reply per bus method as exact JSON, so changing a reply's key order also fails it.
