---
title: M10 aux keeps only open missions in memory; ended ones read back from the ledger
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_173e55c0
cost: { minutes: 13, tokens: 35980 }
id: l-0cdc3ac2
scope: repo
status: active
replaces: l-3e8634f8
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/mission/src/chat/api.ts
  - aux/packages/mission/src/kanban/project.ts
---

DECIDED: MissionChat (chat/api.ts) keeps events per mission (recs) instead of one array+id set; KanbanProjection (kanban/project.ts) indexes tasks per mission. trim() drops every ended mission (isOpen false) untouched for 24 h and cuts a still-held ended chat to its last 200 events; ensure(mission) reads it back through the load() option (missions.ts scanMission: own ledger by seq, then replicated events minus skipImported kinds, kinds-filtered, shared by chat + board + last report, one-entry 15 s memo) and holds it 10 min. list()/board() stay sync for held missions; only the HTTP paths await ensure() (handleChatHttp GET chat, the kanban route in missions.ts http()). 'Open' for the trim = store state open OR store updated_at within a day (refreshOpen), because replayed ledger events carry old stamps. touch(mission) (chat + projection) keeps a mission held when a line/report is posted now (say(), the end-report poster). missions.ts trims gapsRaised, reportedMissions, lastReports, stepResultsByMission by held mission and forgets rerunHandled after 24 h, only at the end of pollOnce (first replay, then every 10 min); chat/projection also trim per replay batch so the replay never holds every ended mission. RULED OUT: making list() async (sync callers, other test files); hydrating inside apply() (a replay would scan the ledger per mission); a mission filter on ledger.read (core has none: kinds filter + local filter). WATCH OUT: (1) wire_trust_overlord.ts (not ours) pushes recommendations/pane acts/replicated approvals through chat.events.push and chat.seen.has/add: MissionChat keeps those two as compat shims routing per mission; an event with no mission (minion approval, request_id only) goes to the shared 'loose' list that every mission reads and trim() ages out. Do not rename them without changing that file. (2) The set trim must run only after the replay batch loop and after gapCandidates/endedCandidates/handleRerunRequests, which read the sets after the whole replay. (3) The all-missions kanban view and minionBoard list held missions only; paneRefs (leftover window finder) forgets ended missions older than a day. (4) Agent Chat missionFeed is sync: it starts ensure() and shows the tail until the next read. (5) eventTask (event_id -> task_id), runsOf and taskRun in missions.ts still grow with the ledger, not in this card. (6) FakeCore ledgers in tests stamp fixed old times: a test that reads chat.list sync after a poll needs the mission recent in the store or a post-now touch.
