---
title: Minion ledger replication wired to the overlord
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_af76e94b
cost: { minutes: 10, tokens: 133009 }
id: l-e28ac95d
scope: repo
status: active
src: agent
touches:
  - core/internal/api/api.go
  - core/internal/fleetd/replicate_server.go
  - core/internal/fleetd/replicate_server_test.go
  - core/internal/ledger/import.go
  - core/internal/ledger/ledger.go
  - core/internal/fleetd/replicate.go
---

Decided: minion session starts Replicator.Run (fleetd/replicate_wire.go startReplicator, 1 s poll, ReplEvery; no append hook exists) when cfg.Ledger is a ledger store (*ledger.Writer). Overlord startOverlord calls serveReplication: ReplServer.Handler on ledger.batch + Link().Listen on trellis.v1.m.*.mem.>. Accepted events land in the new imported_events table (ledger/import.go Import, PK node_id+seq, own event_id/hash kept, not re-chained, secret payload NULL); ledger.read returns local events then imported ones (imported=1), filter.node_id pages one minion's events alone. Ruled out: inserting into events (seq PK collides with the overlord chain). Watch out: the fleet id (registry NewNodeID) is NOT the ledger node_id (--node-id), so ReplServer.Accept binds sender to the ledger node id of its first event (trust on first use, one owner per ledger node id) instead of requiring node_id == sender; two minions with the same --node-id are refused. After an overlord restart the head is reseeded from ImportedHead via ReplServer.Head. Default ledger.read without node_id applies from_seq to every node's own seq and returns only the first imported page.
