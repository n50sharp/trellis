---
title: "Every turn gets one outcome record, appended after turn_end and never awaited"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_75ad3c51
cost: { minutes: 24, tokens: 277453 }
id: l-8ebca854
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/outcome.test.ts
  - aux/packages/agent-runtime/src/outcome.ts
  - aux/packages/aux-sdk/src/types.ts
  - aux/packages/memory/src/db.ts
  - aux/packages/memory/src/projection.ts
  - core/internal/events/events.go
  - schema/v1/events.json
  - aux/packages/memory/src/outcomes.test.ts
  - core/internal/events/events_test.go
---

## Decided
C4 (v1.1.0 M2): loop.ts recordOutcome builds one turn_outcome from what the turn already holds (outcome.ts buildTurnOutcome, all pure) and appends it on a setImmediate tick after the turn_end bus event, from finalizeTurn and from runTurn's thrown-error path. The reply never waits. Usage is summed from the exact usage payloads appended with this turn id (appendLedgerReceipt pushes into turnUsageCalls), so main and compaction lanes both count and cost_usd equals a ledger replay sum. review = review.ts reviewReason(digest) with the profile's learning switch and min_tool_calls; unset for agent 'background' (design 6.2) and for a cron turn whose reply is empty, a placeholder or [SILENT] (outcome.ts replyIsUndelivered, ported from Hermes agent/memory_cron_retention.py cron_reply_is_undelivered + gateway/response_filters.py loose silence rule). skills_used = the /skill name + skill_view calls that worked (args kept only for skill_view); a skill only in the index is never counted. goal = aux-sdk redact first, then cut to 300 chars (a cut before masking can leave half a key). The late owner_signal is outcome.ts ownerSignalUpdate (pure): a correction (review.ts looksLikeCorrection) or thanks regex gives a second record with update:true and no review field, so it never asks for a second review; card C18's background job runs it.
memory: derived outcomes table (turn_id PK) in db.ts OUTCOMES_SQL, part of DERIVED_SQL/DERIVED_TABLES (rebuild drops and replays it), projection.ts applyOutcome: an update changes owner_signal only, or makes the row when no first record exists.

## Tried and ruled out
- A schema_version bump to 2 (the design says 'migration v2'): memory/src/db.test.ts and aux-node/src/memory.test.ts assert the migrations table holds only 1 (not this card's files), and an older build refuses a node.db whose version is newer, so a release rollback would break node.db. The table is additive, so openNodeDb runs OUTCOMES_SQL (IF NOT EXISTS) on every open instead. C17 (bg_jobs) and C12 can do the same, or bump once with those two tests changed.
- Asserting turn_end-before-turn_outcome from the fake core's timeline: the bus event goes agent -> core relay -> aux peer (two hops) while the ledger append is one hop, so the timeline order is random. outcome.test.ts wraps bus.notify and core.ledgerAppend to read the order the runtime sent them.

## Watch out
- AgentRuntime.close() waits (max 2 s) for pendingOutcomes: without it main.ts exited with a ledger.append receipt unread and runtime.test.ts 'main.ts process entry ... exits 0' failed with ECONNRESET.
- A rebuilt session (rebuildSessionFromLedger) sets lastTurnId from any event with a turn_id, turn_outcome included; that is the same turn id, so harmless.
- Hermes agent/review_signals.py was read for names only; its nudge intervals do not apply (Kheira reviews per turn). Nothing in pi fits.
