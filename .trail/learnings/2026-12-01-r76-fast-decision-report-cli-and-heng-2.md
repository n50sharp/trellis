---
title: R76 fast-decision report CLI and audit export
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_fc1758d8
id: l-b17bc91c
scope: repo
status: active
replaces: l-20fccb92
src: agent
touches:
  - aux/packages/mission/src/fast/report.test.ts
  - aux/packages/mission/src/fast/report.ts
  - core/internal/api/audit.go
  - aux/packages/mission/src/fast/api.ts
---

Decided: aux/packages/mission/src/fast/report.ts (summarizeFastReport, formatFastReport, renderFastReport) reads audit.export JSONL rows (core/internal/api/audit.go AuditExportRow), identifies chat-work agent turns by session_id prefix 'work:', and reuses agreementGate/FAST_ON_MIN_CASES/FAST_ON_MIN_AGREEMENT from aux/packages/mission/src/fast/api.ts. Ruled out: counting each unkeyed usage event as a separate check or adding a route/page. Watch out: AuditExportRow has no turn_id field and loop.ts writes one usage event per model call inside a turn, so summarizeFastReport groups all unkeyed work: usage events between user_msg/turn_start boundaries on the same session_id into one turn (1 check, summed tokens, duration from start to last usage event or summed payload.duration_ms/latency_ms), and evaluates PASS/FAIL against the latest non-exact jev_model version.
