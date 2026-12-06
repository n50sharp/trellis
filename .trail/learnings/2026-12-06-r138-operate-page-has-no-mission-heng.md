---
title: "R138: Operate page has 'No mission'; the canvas lists this machine's panes without a mission"
author: Heng
date: 2026-12-06
branch: main
id: l-3a760675
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/static/operate.mjs#renderMissionPicker"
  - "aux/packages/mission/static/operate.mjs#selectMission"
  - "aux/packages/mission/static/operate.mjs#refresh"
---

Decided: renderMissionPicker puts a 'No mission' option (value '') first whenever missions exist; picking it posts /mission/api/selected {mission_id:''} (bindBrowserTabMission select(null): tabs leave every mission) and is remembered as NO_MISSION_PICK ('__none__') in trellis.operate.mission so refresh() keeps it instead of falling back to the first mission. selectMission now loads GET /api/panes (panesUrl) with no mission too: renderPanePickers' filterPanelPanes with a null board lists every live pane, so the owner's attached x- tab and owner-opened apps show and the main canvas picks one. Why: the canvas list was empty without a mission only because the page set state.panes=[] (canvas/src/server /api/panes has no mission filter); with no 'No mission' entry Agent Chat was always inside a mission and a closed one blocked work. Agent Chat with no mission already reaches the in-code explore/source paths (R135 inCodeMachine; test in explore_source_routes.test.ts). Watch out: canvas-state, open-app and minion panes stay per mission (loadCanvasState/loadMinionPanes skip with no selectedId); minion panes are not shown with no mission. Reuse: none (page-only change).
