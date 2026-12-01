---
title: R87 mission turn wall grows with steps
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_f69a44e5
cost: { minutes: 9, tokens: 142707 }
id: l-db60b06d
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/r87_wall.test.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/aux-node/src/api.ts
  - aux/packages/aux-node/src/r87_wall.test.ts
  - aux/packages/fleet/src/minion/intake.ts
  - aux/packages/fleet/src/minion/r87_wall.test.ts
  - aux/packages/fleet/src/minion/types.ts
  - aux/packages/agent-runtime/src/delegate.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/types.ts
---

Decided: turn.run takes optional wall_s (schema/v1/aux-api.json); AgentRuntime stores the effective limit once per turn in ActiveTurnState.wallS (params.wall_s, else profile caps.wall_s) and loop.ts beforeToolCall/finishTurn/the wall timer/the <=0 check all read turn.wallS; delegate.ts reads ParentTurnHandle.wallS (the parent's effective wall), falling back to caps.wall_s only for handles built without it. Mission: missionWallSeconds(steps, agentWallS=600) = min(max(steps*600, agentWallS), max(3600, agentWallS)), undefined for 0 steps; missionStepCount drops the clean-up step (cleanup_last). Set in MissionRunner #runMission by spreading wall_s into the MissionAgentPort request. Fleet: TaskHookResult.wall_s -> TurnRequest.wall_s. aux-node: chat.send reads wall_s via turnWallSeconds (positive, floor, max 3600) and chatTurnParams builds turn.run params. Ruled out: a node:test fake clock for timers (real sockets); the tests move Date.now forward for the tool/finishTurn checks and use small real wall_s values for the timer. Watch out: the wire is NOT complete from files this card owns. wire_turns.ts missionAgentPort/minionAgentsPort/TurnOptions and the chat.send call there, and mission/src/runner/types.ts MissionTurnRequest, still drop or do not type wall_s, so a mission turn only gets the longer limit after those pass wall_s on (the one-line follow-up). The agent's own wall_s is not known to the mission runner: MissionRunnerOptions.agentWallS (default 600) must be set by the node from the agent toml if agents use another cap.
