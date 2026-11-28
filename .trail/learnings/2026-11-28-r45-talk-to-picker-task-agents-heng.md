---
title: "R45 Talk to picker: task agents steerable from Agent Chat"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_9d730a7b
cost: { minutes: 6, tokens: 128023 }
id: l-1b3bde8b
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/src/chat/api.test.ts
  - aux/packages/mission/static/assist-panel.test.mjs
---

Decided: the picker lists real tasks of the mission via GET /mission/api/<id>/chat/agents (MissionChat.agents in mission/src/chat/api.ts); POST chat accepts to=task:<id>|minion:<id>|main, plus resume:true to start a not-running task again as a new task (same newTask path as ask). Replies are the existing chat projection filtered by refs.task_id in assist-panel.mjs pollAgent, polled by the panel's own timer (operate.mjs untouched, R44). Main-machine steer goes through the new MissionChat option localSteer (the core cannot fleet.send to itself); without it falls back to fleet.send. Watch out: missions.ts (not in this card's owns) must pass localSteer (selfRunner.handle('task.steer', payload) in fleet.ts) and selfNode to new MissionChat, else main-machine steer only works if the core loops back. The minion-served page (startMinionPages routes, not owned) has no mission, so its picker stays hidden; needs a follow-up card for an assist/agents route there.
