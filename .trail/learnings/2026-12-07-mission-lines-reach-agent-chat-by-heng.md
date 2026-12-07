---
title: "Mission lines reach Agent Chat by merging the mission feed into the assist history, and a data command shows its answer in every pane (R165)"
author: Heng
date: 2026-12-07
branch: v1014-r165
id: l-6703b649
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/mission_lines.ts
  - aux/packages/mission/src/assist/api.ts
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/mission/src/chat/task_context.ts
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/browser-ext/src/sidepanel_api.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/plan/command_step.ts
  - aux/packages/mission/src/runner/run.ts
---

R165 (Cheng: 'the verbose is zero ... nothing on the chat'). Cause: the runner's step lines go to the ledger and show in GET /mission/api/<id>/chat only; Agent Chat reads assist.json (createAssist.history) which postMissionChatLine fills with a few lines (plan, errors), and the add-on's mergeAssistPoll took only approval cards, so after 'Approved ... Running now' the owner saw nothing. Decided: assist/api.ts GET merges the mission's feed (deps.missionFeed = MissionChat.list, wired in missions.ts via wire_ui_overlord) through assist/mission_lines.ts missionLinesOf for screen operate with a mission_id and for screen browser with the node's selected mission: ids 'agent:<msg_id>' (the id panel pollAgent already uses, so a line never doubles), role owner for human: lines, approval cards/order rows skipped, the 'Plan approved at' line dropped only while an 'Approved ... Running now' card holds the plan, lines before a 'New chat started' message hidden (R163), and the answer says live: true while the newest line is under 150 s old. Panels: assist-panel.mjs polls every livePollMs (3 s) while live (was 12 s idle), skips emitReply/voice for mission_line and hides lines up to the newest shown at New chat (missionLineCut, for a New chat id the node never saved); browser-ext sidepanel_api mergeAssistPoll now takes mission_line messages (cut + CHAT_POLL_LIVE_MS); the minion page (minionui/ui.ts workLines <- WorkRecorder.lines, machineWork) lists its runner's own progress lines the same way. Fix 2: plan/command_step.ts createCommandWay.direct shows an answer's view link in every pane (runner/run.ts now passes show: true always; show: false keeps the view), else runs the app's own show command (CommandPorts.showTool -> wire_learn showTool: a READ command named show/display/fly to/go to/zoom/centre/focus/locate, filled from the answer's lat/lon via showInputs, never the command just run, never a change command so nothing asks the owner), else the line says 'ran in the background, nothing shown on the app screen'. Ruled out: copying every line into assist.json (doubles storage, needs dedupe against the ledger, breaks on restart replay); navigating on watch checks (still never, R-v1.0.11). Watch out: lines are projected from the ledger on every assist poll (MissionChat.list), so keep the merge pure and capped (MISSION_LINES_MAX 300).
