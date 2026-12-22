---
title: "agent names come from this node's profiles, never from agent.list"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_fae4b959
cost: { minutes: 16, tokens: 188669 }
id: l-fbebfa13
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/agents.test.ts
  - aux/packages/aux-node/src/fleet.test.ts
  - aux/packages/aux-node/src/agents.ts
  - aux/packages/aux-node/src/wire_turns.ts
  - aux/packages/aux-node/src/fleet_status.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/fleet/src/dispatch/send.ts
  - aux/packages/aux-node/src/fleet_status.test.ts
  - aux/packages/aux-node/src/wire_learn.test.ts
  - aux/packages/fleet/src/dispatch/send.test.ts
---

## Decided
cu43: agent.list (AgentManager.listAgents, aux/packages/aux-node/src/agents.ts) is not a cheap name list: it calls countSessionsByAgent (sessions.ts), which reads every user_msg, assistant_msg and bg_job_run from seq 1. AuxTurns.listAgents (createAuxTurns, aux/packages/aux-node/src/wire_turns.ts) only ever returned names, so it answers from nodeAgentNames() (agents.ts, the profiles of this process's AgentManager) and asks agent.list only where there is none. That one place covers dispatch and selfAgent (fleet.ts), the TaskRunner's known-agent check, the minion's default agent, the skill test pane (wire_services.ts defaultAgent), overlordRunTurn's first look and the minion chat page. Dispatcher.dispatchReady (aux/packages/fleet/src/dispatch/send.ts) also returns before minions() when nothing is ready.

## Tried and ruled out
The early return alone: a ready task for an offline minion lists the machines on every 5 s tick. A wrapper around ctx.agents in fleet.ts startOverlord (tried first, removed): it missed the minion default agent, the skill test pane and the planner's first look, which reach the same AuxTurns.listAgents.

## Watch out
nodeAgentNames is process state: the AgentManager constructor sets it, closeAll clears it, and a second manager in one process wins. A port wrapper must pass every argument on: fleet_status.ts wrapMissionsCoreWithPageUrls dropped kinds, and TypeScript accepts the shorter function. Not fixed: wire_services.ts defaultAgent passes name strings to fleet.ts nodePaneAgent, which expects {agent} objects, so it returns undefined (on main too). The drop in Ryzen's ledger reading has not been measured after an install.
