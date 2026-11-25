---
title: T173 traces and metrics from replicated ledger
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_e3d9447d
id: l-b7e63f88
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/traces/api.ts
  - aux/packages/mission/src/traces/metrics.ts
  - aux/packages/mission/src/traces/otlp.ts
  - aux/packages/mission/src/traces/spans.ts
  - schema/v1/events.json
---

Implemented createSpans (SEMCONV_VERSION 1.30.0), metrics(), toOtlpJson/createPusher, and handleTraces in aux/packages/mission/src/traces/. Skipped retrieval spans because schema/v1/events.json has no memory recall event kind. Late out-of-order events fill gaps by ts and turn_id; tool_result arriving before tool_call is merged when tool_call arrives. Only whitelisted ID/metric fields are emitted so payload secrets never leak.
