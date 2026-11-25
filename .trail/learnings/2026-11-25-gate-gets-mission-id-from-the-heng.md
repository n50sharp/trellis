---
title: Gate gets mission_id from the pane stamp in PaneActor
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_67e72f97
cost: { minutes: 2, tokens: 46421 }
id: l-e2c6918c
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_trust_minion.test.ts
  - aux/packages/pane/src/controller/observe.test.ts
---

Decided: PaneActor.setModeGate (pane/src/controller/act.ts) merges ev.stamp mission_id/task_id into the ActInfo before calling the gate, since the driver (actions.ts) never knew the stamp. Ruled out: editing driver ActInfo build (no stamp there). Watch out: wire_trust_minion's gate returns no mode when mission_id is missing.
