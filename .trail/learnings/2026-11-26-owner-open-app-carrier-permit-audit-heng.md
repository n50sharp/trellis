---
title: "Owner Open app: carrier, permit, audit, and the one unwired line"
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_da4bf081
cost: { minutes: 11, tokens: 218950 }
id: l-7c84c2ba
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/kanban/fakedom.ts
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/operate.test.mjs
---

decided: the owner's Open app... in a canvas rides the existing fleet kind terminal.run (payload {request_id, open_app|close_app}) and the minion answers terminal.out {request_id, open_app_result}, because the core's fleet kinds are a closed set (core/internal/envelope DefaultKnownKinds) and core is immutable; ruled out a new kind app.open. Chain: operate.mjs mountOpenApp -> POST /mission/api/missions/:id/open-app -> wireUiOverlord mount 'open-app' (handleOpenApp, mission/src/openapp/service.ts createOpenApp) -> port fleet.send terminal.run -> minion wireUiMinion subscribe terminal.run -> createOpenAppMinion (openapp/minion.ts) -> PaneController.open (the same call paneAppHost uses) -> terminal.out back -> overlord resolves the pending request. wire_ui_overlord keeps ONE terminal.out subscription (ui_wiring.test.ts asserts exactly one) and splits terminal vs open_app_result by payload. Permit: the core has no mission-scoped grant (rules are fleet-wide Cedar via change.propose), so the allow is an aux record {mission, node, host:port, by, at} in stateDir/open-app-permits.json, added only when the box is ticked and only after the machine opened the pane; a host named in the mission setup apps needs no box. Audit: no new ledger kind (kinds are closed in core events.go); the row is a pane_opened event with payload.note 'who opened url on machine; allowed host' and mission_id, which trust/audit.ts shows under observations. Watch out: fleet.ts:363 still calls wireUiMinion({port, agent, onError}) without panes: ctx.paneController, so on a real minion the answer is 'this machine has no browser pane controller' until that line passes panes (fleet.ts was not in this card's owns). The pane's actual egress is still decided by the core proxy/app_origin of the launch; the aux permit does not widen it. On Windows the controller's own error text is passed through unchanged (paused card t_a76d054c). operate.mjs adds owner panes to the pickers itself (filterPanelPanes drops live panes when the board has any pane), kept in sessionStorage per mission.
