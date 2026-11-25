---
title: fleet and mission handles wired in aux main (corrected)
author: Heng
date: 2026-11-25
branch: main
id: l-b48403f2
scope: repo
status: active
replaces: l-39e4ad9f
src: agent
touches:
  - aux/packages/aux-node/src/api.ts
  - aux/packages/aux-node/src/main.ts
  - aux/packages/aux-node/src/main_wiring.test.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/wire_services.ts
  - aux/packages/aux-node/src/wire_turns.ts
---

Decided: aux-node main.ts keeps the startFleet/startMissions handles (wire_services.ts, wire_turns.ts): fleet handlers (fleet.tasks.*, mission.*, plan tools) are served on the aux API via AuxApiServerOptions.extraHandlers (api.ts); overlord runTurn (local agent over the aux socket) drives fleet handle.plan and the goal judge; web.createMission starts the planning turn; the dispatch tick runs inside startFleet; /mission/ routes mount on the canvas server. Supersedes l-39e4ad9f, which wrongly said api.ts had no handler slot.
