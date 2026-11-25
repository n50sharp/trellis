---
title: Fleet and mission services wired on a real node
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_479ccc5d
cost: { minutes: 4, tokens: 103729 }
id: l-39e4ad9f
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_turns.ts
  - aux/packages/aux-node/src/main.ts
  - aux/packages/aux-node/src/fleet.ts
  - aux/packages/aux-node/src/missions.ts
---

Decided: main.ts now calls wire_services.startServices (was: discarded startFleet handle, startMissions without runTurn). runTurn (overlord planning + goal judge) and the minion AgentsPort go through the local aux.v1 socket (wire_turns.ts: agent.list, chat.send, events.subscribe, message_end text until turn_end), connected lazily on first turn so startup order does not matter. missions.ts web.createMission fires planMission after missions.create (errors to onError) so mission_planned follows mission_created. The dispatch tick already runs inside fleet.ts startOverlord (setInterval), it only lacked the handle being kept. /mission/ routes mounted on panes.canvas via mountMissionHttp inside startServices. Ruled out: serving FleetHandle.handlers (fleet.tasks.*, mission.*, plan tools) on the aux API: api.ts has no extra-handler slot and is outside this card's owns; startServices returns them as .handlers for a later card that adds one. Watch out: fleet.ts and missions.ts each open fleet.db/mission.db, so tests need a stateDir (with :memory: they are separate databases and start never reaches the dispatch queue). Test: main_wiring.test.ts.
