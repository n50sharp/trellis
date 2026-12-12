---
title: "Aux ledger polling: trust starts at head, missions polls 5 s when idle"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_19e5f271
cost: { minutes: 7, tokens: 95850 }
id: l-7d7fe5df
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.test.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/wire_trust_overlord.test.ts
  - aux/packages/aux-node/src/wire_trust_overlord.ts
---

Decided: wire_trust_overlord.ts finds its start cursor with one ledger.head call (fallback: page forward once with 500-event reads, feeding nothing); the replicated ledger has no head call so it pages once. missions.ts replaced setInterval(poll+degradedTick, 1 s) with a self-scheduling timer: pollMs (1 s) while a mission task runs, a mission is offline-blocked or a mission_created/mission_state_change/mission_rerun_requested event or own append was seen in the last 30 s; else max(pollMs, IDLE_POLL_MS=5 s). degradedTick (which lists ALL missions) only runs when missionRuns() is true. Ruled out: calling missions.list to decide activity (defeats the purpose); heating on replayed history at start (primed flag set after the first pollOnce). Watch out: core caps ledger.read at 500 (api.go), so a limit of 100000 silently returns 500 and a cursor taken from it is wrong; own mission appends wake the poll through the wrapped append in startOverlord; an offline-blocked mission is only in memory (offlineBlocked) so restart never recovered it either.
