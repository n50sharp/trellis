---
title: "R112e rework: watch pictures come from the node's own panes; the last agent check starts early"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_f7dfd8eb
cost: { minutes: 3, tokens: 80627 }
id: l-0c3af6c6
scope: repo
status: active
replaces: l-c2156b39
src: agent
---

Decided: MissionsContext.pane is never set in production (wire_services.ts passes localPanes/localDesktop), so missions.ts watchPaneOf(ctx) builds the frame source: ctx.pane if a test gave one, else the pane controller (act screenshot for the agent in get(pane).ev.agentId) or the desktop shot for desktop:<id> panes; a failed shot gives no picture. withWatchPictures(…, watchPaneOf(ctx), …) then gives the step port a snap on a real node. For an agent-read watch (no port.watchRead, the normal node) run.ts #runWatch starts the check that falls on the end time WATCH_FINAL_READ_S (25 s) early and gives every read wall_s = min(60, seconds left) (no +10, floor 1), so the last read can finish a real agent turn and ends by for_min. Ruled out: letting the last read run past the deadline (breaks 'never later'), a 10 s floor (a model turn cannot finish). Watch out: a watchRead port keeps exact grid times (check at 10:00); the early start applies only to the agent path; the final check's line shows the time it was actually read.
