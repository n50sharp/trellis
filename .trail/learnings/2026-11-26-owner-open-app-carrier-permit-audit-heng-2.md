---
title: "Owner Open app: carrier, permit, audit, wired from fleet.ts"
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_da4bf081
cost: { minutes: 1, tokens: 33403 }
id: l-c3968328
scope: repo
status: active
replaces: l-7c84c2ba
src: agent
touches:
  - aux/packages/mission/src/openapp/service.ts
  - aux/packages/mission/src/openapp/minion.ts
  - aux/packages/mission/static/open-app.mjs
  - aux/packages/mission/static/operate.mjs
  - aux/packages/aux-node/src/fleet.ts
---

decided: the owner's Open app in a canvas rides the existing fleet kind terminal.run (payload {request_id, open_app|close_app}); the minion answers terminal.out {request_id, open_app_result}, because core's fleet kinds are a closed set and core is immutable; ruled out a new kind app.open. Chain: operate.mjs mountOpenApp -> POST /mission/api/missions/:id/open-app -> wireUiOverlord mount open-app (openapp/service.ts createOpenApp) -> fleet.send terminal.run -> minion wireUiMinion -> createOpenAppMinion (openapp/minion.ts) -> PaneController.open (same call paneAppHost uses) -> terminal.out back. Now wired end to end: fleet.ts startFleet passes panes: ctx.paneController (FleetContext.paneController widened to Partial<OpenAppPanes>; main.ts already passes panes.controller) to wireUiMinion; fleet.ts was outside owns but the review required that one line. Permit DEVIATION, accepted: the card says use the existing rules/permit path, but core has no mission-scoped grant (rules are fleet-wide Cedar via change.propose), so the allow is an aux record {mission,node,host:port,by,at} in stateDir/open-app-permits.json (openapp/service.ts createPermitStore), added only when the box is ticked and after the pane opened; mission-scoped, never fleet-wide. Audit: no new ledger kind; a pane_opened event with payload.note and mission_id, shown by trust/audit.ts. Windows: controller error text passed through (card t_a76d054c). Real pane egress is still the core proxy decision; the aux permit does not widen it.
