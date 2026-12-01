---
title: R76 fast-decision report CLI and audit export
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_fc1758d8
id: l-20fccb92
scope: repo
status: active
src: agent
touches:
  - docs/fast-decisions.md
  - core/internal/api/audit.go
  - aux/packages/mission/src/fast/api.ts
---

Decided: aux/packages/mission/src/fast/report.ts (summarizeFastReport, formatFastReport, renderFastReport) reads audit.export JSONL rows (core/internal/api/audit.go AuditExportRow), identifies chat-work agent turns by session_id prefix 'work:', and reuses agreementGate/FAST_ON_MIN_CASES/FAST_ON_MIN_AGREEMENT from aux/packages/mission/src/fast/api.ts. Ruled out: adding a route or page (out of scope). Watch out: AuditExportRow has no turn_id field, so report.ts pairs unkeyed work: usage events with the preceding user_msg/turn_start timestamp on the same session_id (or payload.duration_ms/latency_ms), and evaluates PASS/FAIL against the latest non-exact jev_model version.
