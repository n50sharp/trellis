---
title: R49 R55 machine agents and mission agent in Agent Chat
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_d3f3a87c
cost: { minutes: 6, tokens: 119056 }
id: l-355944c5
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/api.ts
  - aux/packages/mission/static/assist-panel.mjs
---

Decided: machine agents and the Mission agent ride the ASSIST route (POST assist with to=machine:<node>|mission, GET assist/talk for the picker), not mission/chat/api.ts (not owned, task steer only). Machine turns reuse the pane_op fleet path: terminal.run {command:agent_turn, agent_turn:{agent,prompt,session_id}} answered by terminal.out agent_turn_result (agent_chat_route.ts createAgentTurnRemote/createAgentTurnRouter, minion_chat.ts createAgentTurnMinion). Mission agent = runTurn with session mission-agent:<mission> and missionAgentPrompt(brief); it hands work off by JSON tell_machine, up to 4 steps; default brief is deps.context snapshot. Ruled out: giving it terminal tools to read the mission (D27). Watch out: NOT WIRED YET: wire_ui_overlord.ts must pass machines/machineTurn/missionBrief to createAssist, feed terminal.out through createAgentTurnRemote.onOut, and the minion process must mount createAgentTurnMinion with its own turn runner; those files were outside owns. Offline machine = plain line '<name> is offline'.
