---
title: R191 minion Welcome Nous status via fleet.status and GET /mission/api/welcome
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_3cabaf3d
id: l-31ecd622
scope: repo
status: active
replaces: l-bccfd6b4
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/mission/static/welcome.mjs
  - aux/packages/mission/static/welcome_nous.test.mjs
  - aux/packages/mission/static/welcome_r191.test.mjs
  - core/internal/fleetd/frontdoor_nous.go
  - core/internal/fleetd/frontdoor_nous_test.go
  - core/internal/fleetd/ops.go
  - schema/v1/core-api.json
---

Decided: revert core/internal/fleetd/frontdoor_nous.go so minions stay 403 on /ops/setup/nous/*; add optional Nous {state, line} to fleetd.Status in core/internal/fleetd/ops.go (fillNous populates it for all states including signed_in, regenerating schema/v1/core-api.json); wire nousFromFleetStatus in aux/packages/aux-node/src/wire_ui_minion.ts into createMinionUi (aux/packages/mission/src/minionui/ui.ts) so GET /mission/api/welcome returns nous {state, line}; welcome.mjs reads welcomeData.nous on RoleMinion without calling /ops/setup/nous/status. Ruled out: routing /ops/setup/nous/status on PortFrontDoor (minions do not serve PortFrontDoor; minion_pages.ts only serves /mission/api/* and /ops/setup/provider). Watch out: fleetd.Status changes require regenerating schema/v1/core-api.json via cd core && go run ./internal/api/gen so TestCoreAPISchemaMatchesGenerated passes.
