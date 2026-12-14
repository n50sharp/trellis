---
title: "K13: /stop in mission chat stops the mission run"
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_e62cc860
id: l-74592318
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/src/assist/commands.ts
---

Decided: runChatCommand in aux/packages/mission/src/assist/commands.ts now accepts missionId and stopMission, and assist.ts command() passes them when mission_id is present so /stop in a mission's chat stops the mission run and replies 'Stopped. The mission <id> is stopped; nothing more will run.' Elsewhere /stop stops only the chat's turn and says no mission was stopped, naming the Stop button. Removed duplicate endMissionOnStop() call from stopWhileBusy() in assist.ts.
