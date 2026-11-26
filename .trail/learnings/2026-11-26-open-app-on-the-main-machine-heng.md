---
title: "Open app on the main machine runs on the overlord's own pane controller"
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_b0b0a212
cost: { minutes: 11, tokens: 99247 }
id: l-4b419733
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/pane.go
  - aux/packages/mission/src/openapp/service.ts
---

Decided: an overlord node id (fleet.status node_id, core.hello id, or the literal 'overlord' GET /machines uses) in POST /mission/api/missions/:id/open-app goes to createOpenApp deps.askLocal, never fleet.send. wire_ui_overlord.ts builds askLocal by running the SAME createOpenAppMinion handler a minion runs (URL re-validation, stamp mission_id/opened_by/source, error text kept) with agent 'overlord' and a send() that resolves an in-process waiter. Allow, permit store and the pane_opened audit row are untouched service.ts code, so they behave as for minions (permit keyed by the node_id the picker sent). Chain: core [pane] enabled -> trellisd servePane/RegisterPaneCDP (core/cmd/trellisd/pane.go, no Go change needed) -> aux-node main.ts startPanes().controller -> startServices({paneController}) in wire_services.ts -> startMissions({localPanes}) in missions.ts -> wireUiOverlord({localPanes}) -> createOpenApp({askLocal}). No askLocal (no controller, [pane] off) -> 409 E_PANE_UNAVAILABLE naming [pane] enabled/browser. Picker (open-app.mjs renderMachines) lists role=overlord first as 'This main machine (<host>)'. Ruled out: sending to self over fleet (core refuses self-send, and it is the wrong path); changing core/internal/pane (card t_a76d054c owns the Windows launcher). Watch out: permits and the returned node_id use whatever id the caller sent, so 'overlord' and the real node id are different permit keys; if the canvas lists local panes under the real node id the embed key may need canonicalising. node.test.ts 'TRELLIS_CORE_SOCKET env fallback' fails on the unmodified main checkout too (environment).
