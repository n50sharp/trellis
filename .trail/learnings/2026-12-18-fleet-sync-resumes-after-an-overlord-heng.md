---
title: Fleet sync resumes after an Overlord restore; minion restore still blocked
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_0b8e4e94
cost: { minutes: 21, tokens: 123601 }
id: l-d862070f
scope: repo
status: active
src: agent
touches:
  - core/internal/fleetd/replicate.go
  - core/internal/fleetd/replicate_server_test.go
  - core/internal/fleetd/replicate_test.go
  - core/internal/fleetd/replicate_server.go
  - schema/v1/fleet/payloads/ledger.ack.json
  - schema/v1/fleet/kinds.json
---

## Decided
- Overlord restored from an older backup (its stored head for a minion is behind the minion's repl_cursor): ReplServer.Accept now returns the head WITH ErrLedgerGap (core/internal/fleetd/replicate_server.go Accept), and Handler answers a gap with ledger.ack {acked_seq: head, reason: "gap"} instead of no reply. Replicator.Push (core/internal/fleetd/replicate.go Push) rewinds repl_cursor to that head and resends; the overlord's duplicate check makes the resend safe. Only a gap ack BELOW the cursor rewinds, and only once per Push, so a confused overlord cannot make the minion loop.
- The reason field was already in schema/v1/fleet/payloads/ledger.ack.json ("Set when a batch was refused (gap, broken chain)"), so no schema change was needed: LedgerAck.Reason + AckReasonGap.
- Stale epoch and Deliver (aux down) still get no ack, as before.
## Tried and ruled out
- Minion restored from an older backup (T2b, TestReplicateMinionRestoredOlderContinuesChain, skipped): fetching its own events back from the overlord and re-applying them with their ORIGINAL seq/hash cannot be done inside fleetd. ledger.Writer.Append assigns seq/hash itself and caches the head, so writing rows through the Replicator's own sql.DB on ledger.db would desync the Writer and its index. Needs: a ledger.Writer re-apply method (core/internal/ledger), a fetch kind in schema/v1/fleet/kinds.json, and a startup hook that runs the catch-up before the core writes anything new. Not built.
## Watch out
- Until that lands, a restored minion's push fails with "overlord already holds seq N, past this ledger's seq M (was this machine restored from an older backup?)" (TestReplicateOverlordAheadSaysSo); its new events never reach the overlord.
- The overlord's secret events are header + payload_hash only, so a future re-apply on the minion gets no payload for them (the chain still verifies: hash covers payload_hash).
