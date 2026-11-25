---
title: task.steer is a fleet kind (O2M X work)
author: Heng
date: 2026-11-25
branch: main
id: l-16e40873
scope: repo
status: active
src: agent
touches:
  - core/internal/envelope/envelope.go
  - core/internal/fleet/kinds_test.go
  - core/internal/fleet/link_test.go
  - core/internal/fleet/schema/kinds.json
  - core/internal/fleet/validate_test.go
  - schema/v1/fleet/kinds.json
---

Decided: added task.steer to schema/v1/fleet/kinds.json (+ embedded copy core/internal/fleet/schema, payload task.steer.json {task_id, text, by?, run_id?, mission_id?}) and envelope.DefaultKnownKinds, per specs/009-missions O10a. Before this, the mission chat (aux mission/src/chat/api.ts, POST /mission/api/<id>/chat to a minion) got 'fleetd: unknown kind task.steer' from fleet.send, so e2e009 S5 failed. Tests that used task.steer as the example unknown kind (fleet validate_test.go, link_test.go) now use task.bogus; kinds_test.go lists it. Watch out: a new fleet kind needs both schema copies byte-equal (kinds_test), envelope known kinds, and a core release rebuild before live e2e.
