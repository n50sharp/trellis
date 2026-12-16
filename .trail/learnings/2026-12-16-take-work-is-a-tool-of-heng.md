---
title: "take_work is a tool of the Overlord chat agent, but two bus lists still keep it shut"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_b72683f0
cost: { minutes: 16, tokens: 196501 }
id: l-b45ba71b
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/agent_profiles.test.ts
  - aux/packages/aux-node/src/wire_ui_overlord.test.ts
  - aux/packages/tools/src/fleet_work.test.ts
  - aux/packages/tools/src/fleet_work.ts
  - aux/packages/tools/src/index.ts
  - aux/packages/aux-node/src/agent_control.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/aux-node/src/wire_services.ts
  - aux/packages/aux-node/src/agent_profiles.ts
---

## Decided
- The chat agent's take_work (tools/src/fleet_work.ts, toolset fleet, only in overlord-assist.toml) calls bus method fleet.take_work, answered by fleetWorkBusHandlers in aux-node wire_ui_overlord.ts and served through wire_services.ts startServices.
- The bus method is a long poll: {done:false, job} after 12 s, then the tool asks again with the job. A machine may take 10 minutes and a tool's busRequest gives up after 20 s, so no timeout had to grow.
- The mission and the owner come from the owner request the chat is answering (handTurns, keyed by chatKey(sid)), never from the model. No running request, or no open mission = a plain refusal.
- The host runs the same rules as assist.ts handOff through the same work port (busy, planRun, take with wait, postAgent). assist.ts was not touched.
## Tried and ruled out
- Riding an already allowed method (memory.manage): TOOL_BUS_METHODS exists so a tool cannot reach other bus methods by that door.
- Moving handOff out of assist.ts now: the card leaves that to cc6.
## Watch out
- NOT done on this branch: the tool cannot run in production yet. agent-runtime/src/session_store.ts TOOL_BUS_METHODS must list fleet.take_work (and memory_tools_c9.test.ts asserts that set exactly), and aux-node/src/agents.ts BUS_EXTENSION_METHODS must list it or the agent's peer never serves it. Both files were outside the card's owns. Unit tests call the two halves directly and pass without either line.
- assist.ts handOff and the take_work host are two copies of the guard rules until cc6/cc7 removes the JSON way; change both until then.
- The tool waits inside the agent turn (the JSON way waited between turns): check the turn's wall limit before cc6 makes it the only way.
