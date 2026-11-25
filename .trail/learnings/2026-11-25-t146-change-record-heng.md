---
title: T146 change record
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_2ec42a9f
cost: { minutes: 3, tokens: 78695 }
id: l-5eff5598
scope: repo
status: active
src: agent
touches:
  - aux/packages/fleet/src/changes/decide.ts
  - aux/packages/fleet/src/changes/intake.ts
  - aux/packages/fleet/src/changes/store.ts
  - specs/011-mission-changes-code/tasks.md
---

Overlord change record: fleet/src/changes/{store,intake,decide}.ts + wire_changes_overlord.ts. createChanges lives in decide.ts (fleet/src/changes/index.ts is a T135 stub not in owns, so it still needs to re-export createChanges/intakeChange/decideChange, and missions.ts:25 must route change: ids to wireChangesOverlord(...).decide instead of the stub). Gate re-run uses skills runT1Gate with an adapter over port.call gate.run/gate.report; minion report is kept as gate.minion, never trusted. change_proposals shares the FleetMemoryStore DatabaseSync so approve+memory append are one db. wireChangesOverlord opens :memory: fleet.db when no stateDir/memory given (missions.ts passes none yet).
