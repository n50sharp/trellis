---
title: Operation page choice reaches the node by POST /mission/api/selected
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_7fc1a196
cost: { minutes: 3, tokens: 64300 }
id: l-b15dd0a4
scope: repo
status: active
replaces: l-693026fa
src: agent
---

Decided: static/operate.mjs selectMission (also run for the restored selection on first load) POSTs /mission/api/selected {mission_id}; web/routes.ts answers it by calling service.selection.select, which wire_services bindBrowserTabMission binds late (attached tabs re-stamp, audit row 'tab moved to mission'). Ruled out: treating GET /mission/api/<id>/kanban as the selection (the earlier learning claimed this): on the overlord kanban GETs are answered by kanban.handle in the missions.http chain (missions.ts mountMissionHttp) before routes.ts sees them, so that hook never fired; removed. Watch out: /mission/api/selected is not shadowed by the missions.http chain (panes.test.ts proves it through mountMissionHttp with a real startMissions); keep it that way when adding routes to kanban/api.ts.
