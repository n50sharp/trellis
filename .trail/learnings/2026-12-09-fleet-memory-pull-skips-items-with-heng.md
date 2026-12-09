---
title: Fleet memory pull skips items with no handler instead of stalling
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_0770e9f8
cost: { minutes: 7, tokens: 78291 }
id: l-6e0a9540
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_fleetmem.ts
  - aux/packages/aux-node/src/wire_fleetmem.test.ts
---

Decided: wire_fleetmem.ts apply no longer returns on an item whose kind has no handler (that froze since_version: the first shared lesson stopped a minion's skill sync). The item goes to node.db fleet_pull_skipped (version PK, kind, reason, tries) with reason 'no handler' and saveSince moves on. registerHandler(kind) pulls from min(skipped version of that kind) - 1 (nextReplay) and apply handles only versions at or below the cursor that have a skipped row and a handler now, deleting the row once handled; a failed replay only bumps tries and never blocks. A handler that throws keeps the old retry (cursor stays below) and counts tries in the same table with reason 'retry'; at MAX_TRIES=3 the row becomes 'failed', the cursor passes it, later items apply. 'failed' rows are replayed by registerHandler too (every restart re-registers handlers, so a fixed handler picks them up). A replay page with more=true continues from its last item while replayable rows remain, else from the cursor. Ruled out: an in-memory try counter (lost on restart, so a crash-looping node never reaches 3); reusing memory/src/pull.ts createFleetPull (separate store-backed pull, no skip table); Hermes tools/skills_sync.py 'skipped' is only a counter for bundled local skills; Mnemosyne sync_pull resolves by timestamp with no handler per kind; nothing in pi-* dist. Watch out: 'retry' rows sit above the cursor and must stay out of replay (nextReplay filters reason != 'retry'); registerHandler before the minion starts still works because ensureMinion awaits ready before reading node.db.
