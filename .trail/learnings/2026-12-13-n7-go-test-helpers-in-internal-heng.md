---
title: N7 Go test helpers in internal/testkit
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_168fa224
id: l-1a440d30
scope: repo
status: active
src: agent
touches:
  - core/internal/egress/egress_test.go
  - core/internal/errs/errs_test.go
  - core/internal/events/events_test.go
  - core/internal/join/join_test.go
  - core/internal/release/release_test.go
  - core/internal/supervisor/supervisor_linux_test.go
  - core/internal/supervisor/supervisor_windows_test.go
---

Decided: consolidated readLedgerEvents (release, supervisor_linux, supervisor_windows), diffSets/diffKindSets (errs, events), and testEngine/engine (egress, join) into core/internal/testkit/testkit.go as ReadLedgerEvents, DiffSets, and PolicyEngine. Ruled out: putting test helpers in production packages. Watch out: internal/testkit must only be imported by *_test.go files so go list -deps ./cmd/... never includes it.
