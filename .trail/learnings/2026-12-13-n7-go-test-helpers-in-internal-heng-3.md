---
title: N7 Go test helpers in internal/testkit and internal/testkit/sets
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_168fa224
id: l-391e1dc2
scope: repo
status: active
replaces: l-875c168b
src: agent
---

Decided: consolidated ReadLedgerEvents (release, supervisor_linux, supervisor_windows), DiffSets (events via testkit, errs via dependency-free internal/testkit/sets), and PolicyEngine (egress, join) into internal/testkit. Ruled out: importing testkit from errs_test.go directly because testkit -> policy -> errs creates a Go import cycle; solved by placing DiffSets in stdlib-only internal/testkit/sets and having testkit.DiffSets delegate to it. Both thin wrappers stay for callers outside owns: readLedgerEvents in release_test.go (called by confirm_test.go) and testEngine in egress_test.go (called by tunnel_test.go), each delegating to internal/testkit. Watch out: keep internal/testkit/sets dependency-free and never import internal/testkit from non-test files (verified via go list -deps ./cmd/...).
