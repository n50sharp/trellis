---
title: wave-0 trust events
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_8c542c2c
cost: { minutes: 9, tokens: 179095 }
id: l-6e7a07a2
scope: repo
status: active
src: agent
touches:
  - specs/012-trust-modes/tasks.md
  - specs/012-trust-modes/spec.md
  - aux/packages/aux-sdk/src/types.ts
  - core/internal/events/events.go
  - core/internal/events/events_test.go
  - schema/v1/events.json
  - schema/v1/fleet/kinds.json
  - aux/packages/skills/src/index.ts
  - aux/packages/skills/src/sop.ts
  - aux/packages/mission/src/chat/project.ts
---

Added mission_mode_set, mission_recommendation(_done), pane_observed to schema events.json (top enum, $defs.EventKind.enum AND kinds, same order), events.go PayloadFields and aux-sdk EventKind. events_test.go allKinds list had to be extended (outside owns, as in T135).
mission.mode O2M X work kind added to schema/v1/fleet/kinds.json plus the embedded copies under core/internal/fleet/schema, envelope.go known-kind list; fleet/kinds_test.go want table and good-payload table extended (outside owns, as in T135).
LivePaneController lives in aux-node/src/panes.ts (not owned) and extends PaneController, so setModeGate went on PaneController in pane/src/controller/pane.ts; Pane.modeGate carries the gate. appendEvent stamp now covers pane_opened, lease_change, pane_observed; controller.test.ts pinned the old only-pane_action behaviour and was updated.
MissionWebService (web/types.ts) is not owned, so routes.ts reads an optional svc.trust {mode, recommendations, audit} by cast; trust routes 503 until it is set. /mission/api/sops is answered by handleMode too. setTrustProjector hook runs per event before the chat-kind mapping in projectChat.
wireTrustMinion/wireTrustOverlord are no-ops called from fleet.ts startMinion and missions.ts startOverlord. FleetContext gained paneController (wire_services passes it); PaneOpener got optional setModeGate. Overlord router dep is missions.web (the service the router holds), T164 sets web.trust. loadTrustConfig in config.ts reads [mission] default_mode/default_sops.
T155 contracts only; every stub carries STUB(T1NN). Tests outside owns that pin lists were extended: events_test allKinds, fleet kinds_test want/good tables, pane controller.test stamp assertion. Non-owned web/types.ts forced the svc.trust cast in routes.ts.
