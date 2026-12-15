---
title: "Stopped banner: three ways out, and never lift a fleet stop that is not there"
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_42d0de10
cost: { minutes: 23, tokens: 199328 }
id: l-70c2eb82
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/stop.mjs
  - aux/packages/mission/static/stop.test.mjs
  - aux/packages/mission/static/floating.mjs
  - core/internal/fleetd/stop_fleet.go
---

Decided (K14): createStopController in aux/packages/mission/static/stop.mjs owns all of it. recover() backs confirmResume (lift fleet stop, rerun), cancelMission (lift, archive) and liftStop (lift). dropGoneMission() asks GET /mission/api/missions/<id> (404 = deleted, mission.archived = archived) on each poll and before a rerun or archive, so an archive from any screen or tab leaves the banner without operate.mjs having to tell the controller. The poll now runs while anything is stopped, mission-only stops too; its default timer is unref'd so node tests can exit. A poll clears only its own error, so a failed rerun or archive message stays. domStop in floating.mjs presses the banner's buttons.
Watch out: DELETE /ops/stop is not a no-op. core/internal/fleetd/stop_fleet.go sends node.resume to every minion, and that Clear()s a Stop the owner set on the minion itself. Send it only when the fleet is stopped (Cancel and Lift read GET /ops/stop first).
Ruled out: a second set of banner logic on the minion (mountMinionStop in minion-operate.mjs): it has no mission, so its Resume already only lifts the stop. Ruled out: hooking operate-mission-menu.mjs, because chat words and other tabs archive too.
Not done: stoppedMissionId lives in page memory only, so a reloaded page shows a fleet stop with Resume alone, and no Cancel mission button. No confirm sheet on Cancel mission (archive can be undone).
