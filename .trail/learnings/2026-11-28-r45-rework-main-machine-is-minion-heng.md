---
title: "R45 rework: main machine is minion:<own node id>, capability tasks use the claiming minion, minion page has its own routes"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_9d730a7b
cost: { minutes: 10, tokens: 113840 }
id: l-bea72461
scope: repo
status: active
replaces: l-1b3bde8b
src: agent
touches:
  - aux/packages/mission/src/chat/api.ts
  - aux/packages/mission/static/assist-panel.mjs
---

Decided: the planner assigns main-machine steps as minion:<overlord node id> (plan_self.ts), never 'overlord'. MissionChat.isMain (chat/api.ts) is true only when the claimed/assigned minion id equals selfNode (or the legacy literal 'overlord'); aux-node/missions.ts wires selfNode (cached fleet.status node_id, primed by getSelfId) and localSteer (local mission runner steer). chatTask now takes claimed_by from the task's open run, so a capability:<c> task shows the minion that runs it, or 'not started yet' (steer then answers E_CONFLICT). Minion page: minion-operate.mjs mounts the panel with no mission and is not ours, so assist-panel.mjs asks GET /mission/api/minion/agents and POST /mission/api/minion/steer (chat/minion_agents.ts, composed ahead of the restart handler in wire_ui_minion.ts; steer goes through a process-level setLocalSteer set by startMinion). Ruled out: routing the minion page to the overlord chat routes (a minion does not serve them). Watch out: no reply thread on the minion page, only task state refresh; starting a task again is not offered there. Tests must use the real assignee shape minion:<self id>.
