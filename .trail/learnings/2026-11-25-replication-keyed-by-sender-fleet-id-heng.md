---
title: Replication keyed by sender fleet id; ledger.read default local only
author: Heng
date: 2026-11-25
branch: main
id: l-545cb4cd
scope: repo
status: active
src: agent
touches:
  - core/internal/ledger/import.go
  - core/internal/ledger/ledger.go
  - core/internal/fleetd/replicate_server.go
  - core/internal/fleetd/replicate_wire.go
  - core/internal/api/api.go
  - schema/v1/core-api.json
  - aux/packages/aux-sdk/src/types.ts
---

Decided: the overlord stores replicated minion events under the authenticated sender's fleet id (env.Sender), not the event's node_id: trellisd serve opens every ledger with --node-id default 'n-local' (packaging/linux/trellis-boot.service passes none), so all three e2e009 ledgers were 'n-local' and ledger.Writer.Import refused every minion event ('not another node') while ReplServer.Accept refused the second minion ('already replicated'). imported_events.node_id is now the origin fleet id; the event's own node_id is kept in ledger_node_id (part of the hash; ImportedHead returns it to reseed verifyNext after a restart). Decided: ledger.read without filter returns only local events; filter.node_id reads one origin by its seq, filter.imported reads all origins in arrival order with from_seq = import_seq (rowid of imported_events, returned as EventRecord.import_seq). Ruled out: mixing imported rows into the default read (c034372 did): every from_seq cursor reader (aux missions.ts, memory.ts, sessions.ts) took cursor = max(seq) across seq spaces and skipped events. Watch out: imported EventRecord.node_id is the fleet id, so a client cannot recompute its hash from the record alone (needs ledger_node_id, not exposed yet). Tests: fleetd TestReplicationWithSharedDefaultLedgerNodeID, api TestLedgerReadReturnsImportedEvents.
