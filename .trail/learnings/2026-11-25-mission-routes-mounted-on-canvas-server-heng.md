---
title: mission routes mounted on canvas server
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_a28564e7
cost: { minutes: 3, tokens: 80325 }
id: l-1e89a99f
scope: repo
status: active
src: agent
---

Decided: the /mission/ API was unmounted on a real overlord (POST /mission/api/missions 405 from the canvas listener) because canvas mountMissionRoutes was a no-op stub and main.ts dropped the startMissions handle. Now startCanvasServer returns mountMission(handler) (canvas/src/server/index.ts, runs before the GET-only canvas routes); aux-node/src/missions.ts mountMissionHttp(canvas, missions) mounts missions.http() (ops, kanban, chat, judge) then createMissionHandler with the new MissionsHandle.web service (Missions + planEdit + missionStart); main.ts calls it after startPanes/startMissions. Ruled out: a real mountMissionRoutes call in canvas (would add a canvas->mission dependency; canvas is built before missions exist). Watch out: kanban needs ?minion=; changes route still 503 until a ChangesDeps is passed to createMissionHandler; main.ts does not yet close the panes/missions handles on shutdown.
