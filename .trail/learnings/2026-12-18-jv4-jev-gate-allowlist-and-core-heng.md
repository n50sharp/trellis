---
title: "jv4: JEV gate allowlist, and core drops the fast_decision kind outright"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_c9b5ea6b
cost: { minutes: 10, tokens: 98248 }
id: l-33a2bd6f
scope: repo
status: active
src: agent
touches:
  - core/internal/events/events_test.go
  - scripts/no_jev_allow.txt
  - scripts/test_no_jev.py
  - core/internal/events/events.go
  - schema/v1/events.json
  - core/internal/audit/audit.go
  - scripts/ci.sh
---

Decided: core/internal/events/events.go no longer knows the fast_decision kind (const, orderedKinds, field list with jev_model) and schema/v1/events.json lost it from both enums and its definition. No legacy kind kept: jv0 E7 run B showed ledger.Writer.Append/Read/Verify never check the kind (only events.Valid, called by core/internal/audit/audit.go for core's own audit events). The pin is TestOldLedgerWithRemovedKindStillVerifiesAndReads in core/internal/events/events_test.go (not core/internal/ledger/removed_kind_test.go as the jv0 design said: that file is outside this card's owns, and events_test.go already imports ledger). TestRemovedKindIsNotRegistered is the test that fails before and passes after. docs/fast-decisions.md is deleted. Gate: scripts/test_no_jev.py with scripts/no_jev_allow.txt (format: glob | regex-or-* | reason). It scans file names, text lines (git grep -I) and binary files; a regex entry only cuts that text out of the line, so another forbidden word on the same line still fails; a stale entry or one with no reason fails too. scripts/ci.sh already runs unittest discover over scripts/, so it needs no wiring. Ruled out: a blanket docs/** allowlist (it would hide new JEV text in docs/spec); I list only the dated dirs (e2e-effibit01, research, review, ux) and two old plans. Watch out: aux files that still say JEV (aux-sdk/src/types.ts:177 comment, memory/src/skill_runs.test.ts:112 comment, mission work_fast.test.ts old job with rule kind jev, mission voice/notices.test.ts) are outside jv4's owns, so they are allowlisted by regex, not reworded; reword them and drop the entries together. The gate also matches the words fast_decision, fast-decision, fast-shadow, fast_today, /mission/api/fast, typesafe-system-one: a new file with any of them fails. The value fast_route (legacy SkillRunVia, schema/v1/events.json skill_run via enum) is NOT a forbidden word and must stay for old ledgers.
