---
title: Attached browser tabs join the selected mission
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_88ec307b
cost: { minutes: 14, tokens: 179373 }
id: l-26be57cc
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/mission/src/browserext/service.ts
  - aux/packages/tools/src/pane.ts
  - aux/packages/browser-ext/src/sidepanel_api.ts
---

Decided: BrowserExtService stamps each attached tab with the node's selected mission (mission_id, mission_name on the pane view; setMission re-stamps with a 'tab moved to mission <name>' audit row). Agent scoping is a Proxy (browserext/scope.ts scopePanesToMission) applied in panes.ts withTabs on top of browserExt.panes, because browser_ext.ts is outside this card's owns; an agent with no mission (chat assistant) still sees every tab. The agent's mission comes from MissionRunner.missionOfAgent (running task's agent). Selection: wire_services bindBrowserTabMission = explicit POST /mission/api/selected (routes.ts, late-bound service.selection) else runner.currentMission (minion) else latest mission (flow). Side panel gets mission via GET/POST /mission/api/assist (selectedMission dep) because the extension may only call browser/ and assist/ paths. Ruled out: observing GET /<id>/kanban (kanban routes sit in front of routes.ts). Watch out: static/operate.mjs is NOT yet posting the picker choice to /mission/api/selected (not owned here); until it does, the fallback is the latest mission. Run cleanup only closes run.pane_id, so attached tabs stay open.
