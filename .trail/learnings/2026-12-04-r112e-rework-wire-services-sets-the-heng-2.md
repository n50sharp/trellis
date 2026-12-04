---
title: "R112e rework: wire_services sets the pane; the last agent check has a fixed 45 s"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_f7dfd8eb
cost: { minutes: 1, tokens: 1485 }
id: l-e7ed1ec9
scope: repo
status: active
replaces: l-3683c1b1
src: agent
---

Decided: MissionsContext.pane was never set in production, so wire_services.ts now passes pane: nodeFindingPane(paneController, desktop) (missions.ts): frame from the pane controller (act screenshot for get(pane).ev.agentId) or the desktop shot for desktop:<id>; snapshot text from the controller; a failed shot gives no picture. watchPaneOf(ctx) = ctx.pane ?? that. For an agent-read watch (no port.watchRead, every real node) run.ts #runWatch turns every grid point inside the last WATCH_FINAL_READ_S (45 s) into ONE final check that starts 45 s before for_min and gets wall_s 45; earlier reads get min(60, seconds until that start), so none runs into the final one and the watch ends exactly at for_min. Ruled out: left+10 or a 10 s floor (a model turn cannot finish), and letting the last read run past the deadline (breaks never later). Watch out: a watchRead port keeps exact grid times (a check at 10:00); a watch of 45 s or less has no reserve; for a 10 minute watch the checks are 0:00 to 9:00 on the 30 s grid, then the final one at 9:15 (not 9:30 and 10:00); its chat line shows the time it was really read.
