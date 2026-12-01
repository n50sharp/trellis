---
title: R86 machines block for the overlord agents
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_a0f8fb4e
cost: { minutes: 5, tokens: 105888 }
id: l-ed6af59d
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/chat/api.ts
  - aux/packages/mission/src/chat/minion_agents.ts
  - aux/packages/mission/src/chat/project.ts
  - aux/packages/mission/src/assist/r86_context.test.ts
  - aux/packages/mission/src/assist/context.ts
---

Decided: the picture of each machine's task is built in chat/project.ts taskPicture() from the task record plus the task events MissionChat already holds (MissionChat.machineTasks), not from a new store. assist/context.ts formatMachinesBlock() turns it into a block of at most 1200 chars at the start of every mission-agent turn and every operate/browser Chat-agent turn (assist.ts machinesBlockFor, new AssistDeps.machineTasks). It drops detail level by level (note+time, short note, line only, state only) so 8 machines still fit. Quoted machine text sits inside <untrusted> and '<' '>' are stripped so it cannot close the fence. Ruled out: reusing isTraceLine for notes (it hides 'Step N:' lines, which are exactly how the step reached is known); reading status through missionBrief (it only has task id and state). Watch out: AssistDeps.machineTasks is NOT wired yet; wire_ui_overlord.ts (createAssist call) must pass machineTasks: (m) => chat.machineTasks(m) from missions.ts, and the minion page wiring must pass block_detail in MinionAgentTask. Both files were outside this card's owns. MissionChat events are in memory since start, so a restart shows state from the task record only until events replay.
