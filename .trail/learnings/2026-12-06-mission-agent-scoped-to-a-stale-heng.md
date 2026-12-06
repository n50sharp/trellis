---
title: "Mission agent scoped to a stale run hid the owner's attached tab"
author: Heng
date: 2026-12-06
branch: main
id: l-64d2ea4f
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/runner/run.ts#missionOfAgent"
  - aux/packages/mission/src/browserext/scope.ts
  - "aux/packages/aux-node/src/wire_services.ts#paneAppHost"
---

Decided: MissionRunner.missionOfAgent returns the agent's latest RUNNING run (else latest), skipping missions endMission was told ended (#ended). It used to return the FIRST run in #byTask with that agent; a run of an older mission whose turn never came back stayed there, so scopePanesToMission filtered the new mission's attached x- tab out of pane_list and refused pane_snapshot/act on it (E_FORBIDDEN) and the agent drove its own hidden p- pane (effibit01 Changi run, 6 Dec). Also: the runner's D48 pane reuse (#panes) now yields to AppHost.attachedTab(url) so a step uses a tab attached after an earlier step opened a hidden pane; paneAppHost.openPanes no longer offers a hidden pane of an origin whose attached tab the mission uses. Watch out: the tab's mission stamp still comes from bindBrowserTabMission's 3 s sync of runner.currentMission(), so the first seconds of a turn may still see the tab under its previous mission. Ruled out: paneAppHost.open itself (it already preferred an attached tab by origin).
