---
title: Mission name forwarded by the web adapter
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_c0355e38
cost: { minutes: 1, tokens: 1055 }
id: l-4fc999dc
scope: repo
status: active
replaces: l-6b36aa66
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
---

Decided: name sits beside text on mission.create / POST /mission/api/missions and in the mission_created payload (not inside fields); validated in Missions.create (store/api.ts, max 80) and parseCreateInput (web/routes.ts); blank omitted; mission_id never derived; old missions load with no name. Rework: the MissionWebService adapter createMission in aux/packages/aux-node/src/missions.ts now forwards input.name to missions.create; before that the name was validated then silently dropped, and mission_name.test.ts could not catch it because its fake service echoes the name. Watch out: that test uses a fake service, so any new CreateMissionInput field must also be forwarded in the aux-node adapter.
