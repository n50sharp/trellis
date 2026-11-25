---
title: minion mission runner wired into the TaskRunner
author: Heng
date: 2026-11-25
branch: main
id: l-f93d0410
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_services.ts
  - aux/packages/aux-node/src/fleet.ts
  - aux/packages/aux-node/src/wire_turns.ts
  - aux/packages/aux-node/src/missions.ts
---

Rule: on a minion, wire_services.ts starts the missions service before fleet, because the T107 MissionRunner's agents()/sender()/storeResult() must wrap the fleet TaskRunner (FleetContext.missionRunner); its global onTask hook alone only rewrites the turn text, so a mission turn never reported a step and its task never reached running. Rule: the runner's AppHost is paneAppHost(panes.controller) (web origin only; a desktop source throws, so the task blocks app_crash) and its MissionAgentPort is wire_turns.ts missionAgentPort, which turns each tool_execution_end of the chat.send turn into one io.step, i.e. one task.progress. Rule: every minion task.* sender (TaskRunner and the MissionRunner's own raw sender in missions.ts) is fleet.ts ledgerFirstSender, so the minion ledger has task_progress too. Watch out: io.step returns steers that missionAgentPort drops, since aux.v1 has no call to inject a steer into a running turn; the req.tools list is not passed to chat.send either, the agent's toolsets decide (mission_finding must be in them).
