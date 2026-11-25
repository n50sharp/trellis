---
title: e2e009 trust modes run on a second gated mission
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_40cae049
cost: { minutes: 9, tokens: 158259 }
id: l-1f6b8a77
scope: repo
status: active
src: agent
touches:
  - core/e2e/e2e009/trust_modes_test.go
  - core/e2e/e2e009/mission_test.go
  - core/e2e/e2e009/scenarios_test.go
  - aux/packages/mission/src/chat/api.ts
  - aux/packages/mission/src/trust/orders.ts
  - aux/packages/aux-node/src/wire_trust_overlord.ts
  - core/e2e/e2e009/rig_test.go
  - aux/packages/tools/src/pane.ts
  - aux/packages/pane/src/driver/snapshot.ts
  - aux/packages/mission/src/trust/recommend.ts
---

Decided: M1-M4 run on a second mission (mission.json trust block) because no API makes new tasks on a running mission (chat ask/redirect are once per alert). Its steps start at /start but the scripted model (trustScript in trust_modes_test.go) holds each on a gate until the subtest has set the mode, so S1-S6 are untouched. SOP label is data: testdata/sop-e2e-check/SKILL.md has __SOP_LABEL__ filled from TRELLIS_E2E_SOP_LABEL; M3 skips without it. Watch out: not run live here (orchestrator O13e); stop_set events are not asserted, only POST/DELETE /ops/stop 2xx. Drafted result and mode_rule field names come from the tasks.md contract.
