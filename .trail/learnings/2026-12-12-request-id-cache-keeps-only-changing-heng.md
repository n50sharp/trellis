---
title: "Request_id cache keeps only changing methods, 32 MiB, 10 min"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_b2b339ba
cost: { minutes: 5, tokens: 70190 }
id: l-8e9aa7b7
scope: repo
status: active
src: agent
touches:
  - core/internal/api/api.go
  - core/internal/api/idem_mem_test.go
---

Decided: core/internal/api/api.go idempotencyCache (was idempotencyLRU) now holds a successful result only for methods in the idempotentMethods allow-list (ledger.append, blob.put, release.*, term.run, node.*, stop.*, budget.set ...), at most 32 MiB of result bytes (Server.IdempotencyMaxBytes, 0 = default), each for 10 min (idempotencyTTL). Entries leave in add order (FIFO), not by last use, so the expiry scan stops at the first young entry; get no longer moves an entry. An allow-list was chosen over a deny-list so a new read method never silently retains pages. Server.IdempotencyNow is a clock hook for tests. A result bigger than the whole budget is not kept. CacheStats expires old entries first and reads a running byte counter, so the mem line idem_bytes stays <= 32 MiB. Ruled out: stopping the aux client sending request_ids (out of scope); skipping the whole idempotency path for read methods (kept the in-flight dedup and E_CONFLICT check, only the put is skipped). Watch out: a NEW method that changes something must be added to idempotentMethods or its replay guarantee silently stops; the entry-count cap (1024) still exists next to the byte cap; tests are core/internal/api/idem_mem_test.go (run on Ryzen only).
