---
title: "K13: /stop in mission chat stops the mission run"
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_e62cc860
id: l-829b3b89
scope: repo
status: active
replaces: l-74592318
src: agent
touches:
  - aux/packages/mission/src/assist/api.ts
  - aux/packages/mission/src/assist/assist.test.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/src/assist/commands.ts
---

Decided: runChatCommand in aux/packages/mission/src/assist/commands.ts accepts missionId and stopMission, checking stopMission() return value (if null, reports the mission was not running instead of claiming it stopped). api.ts forwards b.to on POST /mission/api/assist/command, and assist.ts command() only passes missionId/stopMission when mission_id is present and input.to is empty so Overlord or machine chats on Operate never stop the selected mission.
