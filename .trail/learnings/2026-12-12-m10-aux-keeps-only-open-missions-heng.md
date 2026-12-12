---
title: M10 aux keeps only open missions in memory; ended ones read back from the ledger
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_173e55c0
cost: { minutes: 16, tokens: 196710 }
id: l-3e8634f8
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.test.ts
  - aux/packages/mission/src/chat/api.test.ts
  - aux/packages/mission/src/kanban/project.test.ts
  - aux/packages/mission/src/chat/api.ts
  - aux/packages/mission/src/kanban/project.ts
---

DECIDED: MissionChat (chat/api.ts) now keeps events per mission (recs) instead of one array+id set; KanbanProjection (kanban/project.ts) indexes tasks per mission. trim() drops every ended mission (isOpen false) untouched for 24 h and cuts a still-held ended chat to its last 200 events; ensure(mission) reads the mission back through the load() option (missions.ts scanMission: own ledger by seq, then replicated events, kinds-filtered, shared by chat+board+last report, 15 s one-entry memo) and holds it 10 min. Reads are sync for held missions, so list()/board() stay sync; only the HTTP paths (handleChatHttp GET chat, the kanban route in missions.ts http()) await ensure(). missions.ts trims gapsRaised, reportedMissions, lastReports, stepResultsByMission by 'held mission' and forgets rerunHandled after 24 h, only at the end of pollOnce. RULED OUT: making list() async (callers and other test files are sync); hydrating inside apply() (a replay would scan the ledger per mission); a mission_id filter on ledger.read (core has none, kinds filter + local filter used). WATCH OUT: (1) the set trim must run only after the replay batch loop and after gapCandidates/endedCandidates/handleRerunRequests, those read the sets after the whole replay. (2) the all-missions kanban view and minionBoard now list held missions only; paneRefs (leftover window finder) forgets ended missions older than a day. (3) Agent Chat missionFeed is sync: it starts ensure() and shows the tail until the next read. (4) eventTask (event_id -> task_id) and runsOf/taskRun in missions.ts still grow with the ledger, not in this card. (5) apply() on a mission that already left memory starts a partial record; ensure() merges by event_id.
