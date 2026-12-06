---
title: "R138b: Open app works with 'No mission' through the _none mission id"
author: Heng
date: 2026-12-06
branch: main
id: l-72f80437
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/openapp/service.ts#NO_MISSION_ID"
  - "aux/packages/mission/static/operate.mjs#NO_MISSION_APP_ID"
---

Decided: the Operate page's Open app and Close use mission id '_none' when 'No mission' is picked (operate.mjs NO_MISSION_APP_ID -> POST /mission/api/missions/_none/open-app). openapp/service.ts NO_MISSION_ID: mission() returns no mission apps instead of a 404, and missionField() leaves mission_id off the open_app/close_app messages and the pane_opened rows, so the pane is stamped with no mission (the canvas lists it; isStaleMissionPane never closes it). Permits for addresses the owner allows are kept under '_none' (remembered for the next no-mission open). Why: with every mission archived the page said 'Pick or create a mission first' and open-app.mjs submit() returned early (getMissionId() was ''). Ruled out: a new route (/mission/api/open-app): handleOpenApp's regex, the owner check and the wire mount already serve /missions/<id>/open-app, a reserved id reuses them all; real ids are m-<ULID> so '_none' cannot clash. Reuse: none (page + service change).
