---
title: R191 minion Welcome Nous status via GET /ops/setup/nous/status
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_3cabaf3d
id: l-bccfd6b4
scope: repo
status: active
src: agent
touches:
  - core/internal/fleetd/frontdoor_nous.go
  - aux/packages/mission/static/welcome.mjs
---

Decided: allow owner-only read-only GET /ops/setup/nous/status on RoleMinion in core/internal/fleetd/frontdoor_nous.go (handleNousStatus -> nousauth.MinionReport, fallback signed_out when nil), while keeping POST start/signout 403 via nousGuard. In aux/packages/mission/static/welcome.mjs, minions now fetch /ops/setup/nous/status (skipping /mission/api/machines notices) and render MINION_NOUS_COPY ('Signed in through the overlord', 'Waiting for the overlord', 'Using the API key', 'Not signed in; sign in on the overlord') with #nous-signin-btn hidden and disabled. Ruled out: reading fleet.status in minionui/ui.ts because wire_ui_minion.ts joinFromFleetStatus only forwards {state, overlord} and ops.go fillNous omits StateSignedIn from degraded[]. Watch out: TestFrontDoorNousMinionRefused and R191 minion frontdoor tests must use rt.nousRoutes(mux) with loginTailnetNode and SetCanvas because minions do not listen on PortFrontDoor; SaveFromOverlord ignores older expiries, so test expired tokens in a fresh vault.
