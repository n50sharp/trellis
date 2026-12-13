---
title: Ledger paging and row scan unified in package ledger
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_3bb6f8da
id: l-591fc015
scope: repo
status: active
src: agent
touches:
  - core/internal/ledger/page.go
  - core/internal/ledger/ledger.go
---

Decided: Writer.Page (core/internal/ledger/page.go) owns index-vs-scan and local-vs-imported routing plus the 500-row DefaultMaxQueryLimit cap, returning ([]Event, next, error). One eventBaseCols/eventCols and scanEvent(rows, extra...) in core/internal/ledger/ledger.go serve Read, Verify, query.go scanEventRows, and import.go (ImportedEvents via scanEventRows, importedSinceEvents via scanEvent(rows, &importSeq)). api.go handleLedgerRead keeps only param validation and applyAgentPrincipal (shared with audit.go handleLedgerQuery); audit.go handleAuditExport pages through Writer.Page via buildQueryFilter. api.SetLedgerReadObserver forwards to ledger.SetReadObserver so page scan fetch counts remain observable. Ruled out: keeping separate 17-column Scan blocks or returning page[last].Seq+1 from scanPages when out hits limit, because returning out[last]+1 aligns scan next cursors identically with ReadIndexed. Watch out: Event.ImportSeq (omitempty) is 0 for seq-ordered reads (ImportedEvents, local) and populated only for Imported=true arrival-order reads; scanEvent sets ev.Payload unconditionally so Verify still detects tampered rows where both blob_ref and payload_ct are non-null.
