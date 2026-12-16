---
title: "take_work is a tool of the Overlord chat agent, open through both bus lists"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_b72683f0
cost: { minutes: 6, tokens: 93777 }
id: l-4224e9b6
scope: repo
status: active
replaces: l-b45ba71b
src: agent
touches:
  - aux/packages/agent-runtime/src/memory_tools_c9.test.ts
  - aux/packages/aux-node/src/wire_ui_overlord.test.ts
  - aux/packages/aux-node/src/agents.test.ts
---

## Decided
- The chat agent's take_work (tools/src/fleet_work.ts, toolset fleet, only in overlord-assist.toml) calls bus method fleet.take_work, answered by fleetWorkBusHandlers in aux-node wire_ui_overlord.ts and served through wire_services.ts startServices.
- A bus method a tool calls must be listed twice: agent-runtime session_store.ts TOOL_BUS_METHODS (the tool may call it; memory_tools_c9.test.ts asserts the set exactly) and aux-node agents.ts BUS_EXTENSION_METHODS (the agent peer serves it). Both list fleet.take_work.
- The bus method is a long poll: {done:false, job} after 12 s, then the tool asks again with the job. A machine may take 10 minutes and a tool busRequest gives up after 20 s, so no timeout had to grow.
- The mission and the owner come from the owner request the chat is answering (handTurns, keyed by chatKey(sid)), never from the model. No running request, or no open mission = a plain refusal.
- The host runs the same rules as assist.ts handOff through the same work port (busy, planRun, take with wait, postAgent). assist.ts was not touched; the JSON take_work still works.
## Tried and ruled out
- Riding an already allowed method (memory.manage): TOOL_BUS_METHODS exists so a tool cannot reach other bus methods by that door.
- Moving handOff out of assist.ts now: the card leaves that to cc6.
## Watch out
- Tests that call the handler or the tool directly pass with either list entry missing. Keep the two tests that go through the doors: memory_tools_c9.test.ts and "CC4: agents.ts serves fleet.take_work" in wire_ui_overlord.test.ts.
- NOT done: assist.ts handOff and the take_work host are two copies of the guard rules until cc6/cc7 removes the JSON way; change both until then.
- NOT done: the tool waits inside the agent turn (the JSON way waited between turns); check the turn wall limit before cc6 makes it the only way.
- NOT done: the comment on ToolCore.busRequest in tools/src/registry.ts still says only memory.manage and skill.health pass (file outside this card's owns).
