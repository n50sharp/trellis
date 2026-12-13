---
title: N7 Go test helpers in internal/testkit and internal/testkit/sets
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_168fa224
id: l-875c168b
scope: repo
status: active
replaces: l-1a440d30
src: agent
touches:
  - core/internal/errs/errs_test.go
  - core/internal/release/release_test.go
  - core/internal/testkit/testkit.go
---

Decided: consolidated ReadLedgerEvents (release, supervisor_linux, supervisor_windows), DiffSets (events via testkit, errs via dependency-free internal/testkit/sets), and PolicyEngine (egress, join) into internal/testkit. Ruled out: importing testkit from errs_test.go directly because testkit -> policy -> errs creates a Go import cycle; solved by placing DiffSets in stdlib-only internal/testkit/sets and having testkit.DiffSets delegate to it. Also removed the dead readLedgerEvents wrapper in release_test.go. Watch out: keep internal/testkit/sets dependency-free and never import internal/testkit from non-test files (verified via go list -deps ./cmd/...).
