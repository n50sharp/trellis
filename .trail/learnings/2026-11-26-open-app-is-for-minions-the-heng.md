---
title: "Open app is for minions: the picker drops the overlord and the service answers 400"
author: Heng
date: 2026-11-26
branch: main
id: l-dcfd566f
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/openapp/service.ts
---

decided: only minions run canvas panes, so static/open-app.mjs filters role overlord out of GET /machines and createOpenApp.online() answers 400 E_BAD_REQUEST (The main machine cannot open apps in a canvas; pick a minion) for a MachineInfo flagged overlord; wire_ui_overlord.ts machine() flags the node whose id is fleet.status top-level node_id (the overlord row of GET /machines), falling back to core.hello. ruled out: letting the overlord open a local pane (no controller serves canvases there). watch out: fleet.status nodes[] never lists the overlord, so before this the picker offered a machine the service answered 404 not in this fleet.
