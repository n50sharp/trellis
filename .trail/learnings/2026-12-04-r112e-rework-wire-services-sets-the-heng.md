---
title: "R112e rework: wire_services sets the pane; the last agent check has a fixed 45 s"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_f7dfd8eb
cost: { minutes: 2, tokens: 21480 }
id: l-3683c1b1
scope: repo
status: active
replaces: l-0c3af6c6
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/missions_watch_pictures.test.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/runner/watch.test.ts
---

Decided: MissionsContext.pane was never set in production, so wire_services.ts now passes pane: nodeFindingPane(paneController, desktop) (missions.ts): frame from the pane controller (act screenshot for get(pane).ev.agentId) or the desktop shot for desktop:<id>; snapshot text from the controller; failed shot = no picture. watchPaneOf(ctx) = ctx.pane ?? that. For an agent-read watch (no port.watchRead, every real node) run.ts #runWatch turns every grid point inside the last WATCH_FINAL_READ_S (45 s) into ONE final check that starts 45 s before for_min and gets wall_s 45; every earlier read gets min(60, seconds until that start), so no read runs into the final one and the watch ends exactly at for_min. Ruled out: left+10 or a 10 s floor (a model turn cannot finish), and letting the last read run past the deadline (breaks 'never later'). Watch out: a watchRead port keeps exact grid times (check at 10:00); a watch of 45 s or less has no reserve; the final line shows the time it was actually read, so a 10 minute watch checks at 0:00 ... 9:00, 9:30 (grid) then the final at 9:15 is skipped over: grid points 9:15 and after become the one final check at 9:15.
