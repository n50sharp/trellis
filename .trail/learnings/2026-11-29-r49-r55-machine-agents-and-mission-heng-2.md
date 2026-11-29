---
title: R49 R55 machine agents and mission agent in Agent Chat
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_d3f3a87c
cost: { minutes: 1, tokens: 41866 }
id: l-a7418b4c
scope: repo
status: active
replaces: l-355944c5
src: agent
---

Machine agents (R49) go over the fleet: agent_turn on terminal.run, agent_turn_result on terminal.out, createAgentTurnRemote on the overlord, createAgentTurnMinion on the minion. The mission agent (R55) is the overlord turn with a brief. Reading the mission uses mission tools only (D27). Offline machine gives the exact plain line '<name> is offline' with no name prefix. WIRED: wire_ui_overlord.ts passes machines, machineTurn and missionBrief to createAssist, and wire_ui_minion.ts mounts createAgentTurnMinion. The brief comes from router.getPlan plus router.missionStatus (missions.ts, consumer.taskStates and the last 8 findings): objective, sub objectives, apps, plan steps with assignee, task states, recent findings. Watch out: a router without missionStatus gives a brief with no task states, so keep that method on the real router.
