---
title: Overlord dispatch needs the core node_id from socketFleetCore.hello (main-machine steps waited forever)
author: Heng
date: 2026-11-26
branch: acloop
id: l-532d80f7
scope: repo
status: active
src: agent
touches:
  - "aux/packages/aux-node/src/fleet.ts#socketFleetCore"
  - aux/packages/aux-node/src/fleet_rpc_id.test.ts
---

Live check on 0.9.12-ui: a mission step assigned to the main machine (minion:n-local) was logged waits: no online minion fits minion:n-local and never ran. Cause: fleet.ts startOverlord selfId() takes fleet.status node_id else port.hello().node_id, but socketFleetCore().hello() returned only {role}, so the overlord id stayed empty and the local row (selfRunner) never joined the dispatch directory; unit tests used fake ports that carried node_id. Decided: hello() keeps node_id from core.hello (FleetCorePort.hello type gained node_id?). Ruled out: patching the planner row (plan_self.ts already read core.hello directly). Watch out: any fake FleetCorePort in tests must mimic the real hello shape, which has node_id on an overlord.
