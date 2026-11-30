---
title: Filtered ledger.read uses the event index
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_3ab74e7f
cost: { minutes: 6, tokens: 83936 }
id: l-c4de62a0
scope: repo
status: active
src: agent
touches:
  - core/internal/api/api.go
  - core/internal/ledger/query.go
  - core/internal/ledger/ledger.go
  - core/internal/ledger/query_test.go
---

Decided: handleLedgerRead (core/internal/api/api.go) now asks Writer.ReadIndexed (core/internal/ledger/query.go) for rows when filter.kinds, agent_id or session_id is set on a local read; it fetches only the matching seqs (50k events, 20 matches: 0.5 ms vs 627 ms scan). matches() still runs on every row, so the agent-principal rule is unchanged, and agent_id looks up both 'x' and 'agent:x' because the index stores the raw value. ReadIndexed never rebuilds or catches up the index (unlike Query): it returns ok=false when the index head is not the ledger head, there is no index file, or no indexed field is set, and the handler falls back to the 500-row page scan from the current cursor. It opens an existing index file this process has not opened yet, because appendIndexLocked skips a nil idxDB and would otherwise leave the index behind after every restart. Ruled out: calling Query/ensureIndexLocked from the read path (a first call on a big ledger rebuilds the whole index while holding the writer lock). Watch out: if the index falls behind, reads stay on the slow scan until some ledger.query catches it up; the test seam is api.SetLedgerReadObserver (nil in production).
