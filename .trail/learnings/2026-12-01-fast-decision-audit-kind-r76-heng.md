---
title: fast_decision audit kind (R76)
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_7bd8e31c
cost: { minutes: 1, tokens: 34603 }
id: l-94cf43e7
scope: repo
status: active
src: agent
touches:
  - core/internal/events/events.go
  - schema/v1/events.json
---

Decided: JEV fast-path decisions get one closed kind fast_decision in core/internal/events/events.go (Kind const, orderedKinds, payloadFieldsByKind) and schema/v1/events.json (two enum lists plus a kinds entry), copied from how R75-3 added op_saved. Fields are ids, numbers, hashes and enums only (use route|monitor|slot, decided, confidence, margin, floor, jev_model, latency_ms, input_tokens, cost_usd, outcome acted|fell_back|shadow, fallback_reason, state_sha256, optional mission_id/task_id/job_id/agree). Ruled out: any free-text field, so the words sent to JEV are never stored; TestFastDecisionKind in events_test.go fails if one named content/text/prompt/message/reply/state appears. Watch out: TestEventsSchemaConformance compares PayloadFields with schema properties exactly, so a new field must be added in both places; the writer (jevcore, aux) is a separate card.
