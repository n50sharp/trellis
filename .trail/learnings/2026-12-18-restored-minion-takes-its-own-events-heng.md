---
title: "Restored minion takes its own events back with Reapply, refuses secrets and forks"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_c5b2941d
cost: { minutes: 23, tokens: 236605 }
id: l-787ebaba
scope: repo
status: active
src: agent
touches:
  - core/internal/fleet/kinds_test.go
  - core/internal/fleetd/replicate_server_test.go
  - core/internal/fleetd/replicate_test.go
  - core/internal/fleetd/replicate_wire_test.go
  - core/internal/ledger/reapply_test.go
  - core/internal/ledger/reapply.go
  - core/internal/ledger/ledger.go
  - schema/v1/fleet/kinds.json
  - schema/v1/fleet/payloads/ledger.batch.json
  - schema/v1/fleet/payloads/ledger.ack.json
---

Decided (bk1d): a minion restored from an older backup fetches its own events past its ledger head from the Overlord (ledger.fetch M2O on trellis.v1.m.<id>.req.ledger.fetch, because natsx NodePermissions already lets a node publish req.>; mem.ledger.fetch would be refused by NATS) and re-applies them with ledger.Writer.Reapply (core/internal/ledger/reapply.go), which inserts each event as it is (seq, event_id, ts, prev_hash, hash kept) only when seq = head+1, prev_hash = head hash, node_id = this ledger, imported = 0, and rowProblem (ledger.go, now shared with Verify) passes; one transaction, all or nothing, moves the cached head, user_version and the audit index. The Overlord answers from ledger.Writer.ImportedOriginal, which gives back ledger_node_id as node_id and imported 0 (ImportedEvents returns the fleet id and imported 1, whose hash would not recompute). Replicator.CatchUp (fleetd/replicate.go) runs in the replicator goroutine before its first push (replicate_wire.go startReplicator), pages with More, and moves repl_cursor to the new head. Tried and ruled out: running CatchUp synchronously in the session (an older Overlord without the kind costs a 10 s timeout before hello and heartbeats). Watch out: (1) OPEN 1 default: a secret event comes back without payload; its hash checks but Verify fails on a row with neither payload_ct nor blob_ref, so Reapply REFUSES it (plain words, nothing written) - such a minion stays forked; needs an owner decision. (2) OPEN 2: if the core appended before the catch-up, CatchUp refuses with 'already wrote seq N after it was restored'; nothing is rewritten. (3) NOT done: nothing stops the core appending between start and link-up (main.go, not owned, appends before serveFleet; aux may append), so on a real install the catch-up can lose that race; not verified live (Ryzen install is off limits). (4) An older Overlord rejects ledger.fetch as an unknown kind (peer_rejected event there) and the minion logs a timeout once per session.
Cause: Writer.Append (core/internal/ledger/ledger.go) writes an empty payload as a zero-length BLOB, and modernc sqlite v1.62.0 conn.go:275 columnBlob returns nil for a zero-length blob, so Writer.Verify (rowProblem in ledger.go) fails with 'both payload_ct and blob_ref are null' on that row. Evidence: on Ryzen run 47e88ebc24 the four tests in core/internal/ledger/reapply_test.go that called Verify on a fixture with an empty seq-3 payload failed, while TestImportedOriginalGivesEventsBackAsWritten, which does not call Verify, passed. Decided: bk1d left Append and Verify alone because the mismatch predates it and a fix needs its own red test; the reapply fixture uses non-empty payloads. Reapply turns a missing payload_ct whose payload_hash is sha256 of nothing back into an empty payload, because it must leave the row as Append wrote it. Watch out: any empty-payload event makes ledger.verify fail; a fix could let rowProblem accept a NULL payload_ct when payload_hash is the empty hash.
