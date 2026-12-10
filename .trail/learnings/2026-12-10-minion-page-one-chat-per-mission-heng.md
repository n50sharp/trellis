---
title: "Minion page: one chat per mission, fed by the work recorder's feed"
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_9127108c
cost: { minutes: 19, tokens: 277510 }
id: l-62e9b2b2
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/r196_minion_missions.test.ts
  - aux/packages/mission/src/minionui/r196_mission_chat.test.ts
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/mission/src/chat/task_context.ts
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/mission/src/ui/minion_r196.static.test.ts
  - aux/packages/mission/static/minion_r196.test.mjs
---

Decided (v1.1.1 D20, R196): the minion page gets a chat per open mission. aux/packages/mission/src/chat/task_context.ts: WorkLine/WorkTask carry mission_id + mission_name (task.assign body mission_name, else payload); createWorkRecorder gains feed(): the overlord's order per task ('The overlord sent a task: <title> (N steps: ...)'), the runner's progress rows (same ids as lines()) and 'Finished:'/'Stopped:' outcomes. lines() stays progress only on purpose: mission/src/minionui/r165.test.ts and aux-node minion_step_lines.test.ts pin its exact contents. missionsOf() groups tasks by mission (running>queued>blocked>done); open = not done. minionui/ui.ts: GET /mission/api/minion/missions, GET /mission/api/assist/talk in D18's TalkEntry shape (kind overlord named 'This machine' = this machine's own agent chat, then one kind mission entry per open mission), GET assist?mission_id= (feed lines + ra.list(mission) run approvals + history approvals of that mission + the owner's steer rows), POST assist with mission_id = steer that mission's newest running task via deps.steer (wire_ui_minion.ts passes minion_agents.ts steerLocal; 409 with a plain line when none runs), POST assist/new with mission_id = per-mission New chat. R194: when deps.missionWork is wired, the default chat hides lines and approvals of OPEN missions; a done mission leaves the list and its progress lines return to the machine chat. Without missionWork nothing changes (r80/d101/r165 tests rely on that). The shared assist-panel.mjs needs no change: a talk list from /assist/talk turns on its picker and openChat(mission) polls assist?mission_id=; its /<mission>/chat and /chat/agents calls 404 on a minion and are ignored. minion-operate.mjs: task cards name the mission and a 'Mission chat' button calls the panel's setMission. Ruled out: answering the overlord's /mission/api/<id>/chat on the minion (needless second shape); naming the default entry 'Overlord' (a message there goes to this machine's agent, not the overlord). Watch out: overlord steers/cancels (task.steer/task.cancel) do not reach machineWork (fleet.ts feeds only assign and the runner's own events), so the mission chat shows the owner's own steers from this page but not steers sent from the overlord; panel placeholder 'Ask how to fill this in' and the @-mention hint still show in a minion mission chat (assist-panel.mjs, not this card's file). RunApprovals.request returns {approval, decision}: use .approval.id.
