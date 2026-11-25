---
title: e2e009 UI flow rig
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_bef87b16
cost: { minutes: 8, tokens: 144044 }
id: l-300c7f48
scope: repo
status: active
src: agent
touches:
  - core/e2e/e2e009/scenarios_test.go
  - core/e2e/e2e009/fleet_tail_test.go
  - specs/015-ui-flow/tasks.md
  - core/e2e/e2e009/trust_modes_test.go
  - core/e2e/e2e009/mission_test.go
  - core/e2e/e2e009/rig_test.go
  - core/e2e/e2e009/upstream_test.go
  - core/internal/fleetd/frontdoor_provider.go
---

U1-U5 live in core/e2e/e2e009/ui_flow_test.go. Decided: the rig (rig_test.go joinAndStartMinion) mints the minion lines through the front door with label=member_id (PUT team first, POST /ops/setup/authkey, then install-line) and approves via /ops/setup/approve, falling back to the CLI invite if the front door refuses; U3 reads the recorded team states. Ruled out: CLI node invite has no label flag. Watch out: the /egress/<provider> call in U1 uses the admin socket via curl and was never run live; policy or principal may refuse it. Provider api is sent as anthropic-messages because the fake upstream only speaks Anthropic SSE.
