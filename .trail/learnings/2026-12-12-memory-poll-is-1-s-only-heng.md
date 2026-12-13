---
title: Memory poll is 1 s only while a turn or background job runs
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_20682726
cost: { minutes: 5, tokens: 61904 }
id: l-9b380543
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/memory.ts
  - aux/packages/aux-node/src/api.ts
---

Decided: api.ts isActive = activeTurns.size>0 || nodeBackground().gate.held (an idle agent-runtime process no longer counts); MemoryService.startPolling ticks every pollMs (1 s) but an inactive tick only kicks once idlePollMs (15 s, DEFAULT_IDLE_POLL_MS) has passed since the last kick(); chat.send calls memory.kick() right after activeTurns.set so the turn start syncs once at once. Ruled out: a second 15 s timer or re-arming setInterval (one tick timer plus a last-kick clock is simpler and tests with a mocked setInterval). Watch out: mission-step turns do not use activeTurns, so their ledger rows reach recall within 15 s (or at the next chat turn start), not 1 s; the test in memory.test.ts counts syncs by wrapping svc.sync and needs a real pause per tick because kicks coalesce.
