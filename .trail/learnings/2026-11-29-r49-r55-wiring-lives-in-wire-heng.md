---
title: R49/R55 wiring lives in wire_ui_overlord and wire_ui_minion
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_d3f3a87c
cost: { minutes: 3, tokens: 81175 }
id: l-e343655a
scope: repo
status: active
src: agent
---

Decided: the machine-agent route (agent_chat_route.ts, minion_chat.ts) only works if wired: wire_ui_overlord.ts passes machines (fleet.status nodes + the main machine), machineTurn (createAgentTurnRouter over createAgentTurnRemote) and missionBrief (router.getPlan) to createAssist, and routes agent_turn_result from the single terminal.out subscription via agentTurn.onOut. wire_ui_minion.ts mounts createAgentTurnMinion on terminal.run; fleet.ts startFleet gives it chatTurn from ctx.agents.runTurn. Offline/unknown machine answers are plain lines (assist.ts answerTo skips applyNamePrefix). Watch out: unit tests with an injected fake machineTurn hid the missing wiring; the test in wire_ui_overlord.test.ts joins the real overlord and minion wiring through a fake fleet port.
