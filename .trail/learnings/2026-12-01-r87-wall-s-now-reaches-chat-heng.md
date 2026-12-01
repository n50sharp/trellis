---
title: R87 wall_s now reaches chat.send through wire_turns
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_f69a44e5
cost: { minutes: 3, tokens: 50732 }
id: l-25a92d41
scope: repo
status: active
replaces: l-db60b06d
src: agent
touches:
  - aux/packages/aux-node/src/wire_turns.ts
  - aux/packages/mission/src/runner/types.ts
---

Decided: the ports that turn a runTurn into chat.send live in aux-node/src/wire_turns.ts (not agents.ts). TurnOptions, missionAgentPort.runTurn and minionAgentsPort.runTurn now pass req.wall_s on, createAuxTurns.turn adds it to the chat.send params, and mission MissionTurnRequest (runner/types.ts) has wall_s?. Together with api.ts chatTurnParams and turn.run wall_s in agent-runtime, a 5-step mission task now really gets 3000 s. Replaces the earlier learning, whose follow-up note (ports drop wall_s) is now done. Watch out: r87_wall.test.ts in aux-node checks each hop (createAuxTurns params, both ports); a new port that builds TurnOptions by hand must copy wall_s or the owner's bug returns silently. MissionRunnerOptions.agentWallS (default 600) is still not read from the agent toml.
