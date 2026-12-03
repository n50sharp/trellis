---
title: "R106: Single approval for Watch/Learn on browser_ext tabs"
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_c043203a
id: l-12e0683c
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.test.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/browser-ext/src/sidepanel_api.ts
  - aux/packages/mission/static/learn.mjs
  - aux/packages/mission/static/learn.test.mjs
---

Decided: coalesce startRec + startApi in aux/packages/aux-node/src/wire_learn.ts (createLearnWiring / ext.setLearnHandler) using a per-pane watchApprovals map (task_id learn-watch:<pane>:<seq>, wording via watchLearnApprovalText) and a one-shot preapprovedApi set consumed by ports.approve during that same start. Approving starts both rec and api; denying starts neither; a later separate startApi asks again. In aux/packages/browser-ext/src/sidepanel_api.ts (startWatchLearn) and aux/packages/mission/static/learn.mjs (start when isExtPane), await Promise.resolve() between dispatching rec/start and api/start so rec/start registers watchApprovals before api/start arrives. Checked Operation/minion pages (learn.mjs): browser_ext panes called both /browser/learn/rec/start and /browser/learn/api/start so they also asked twice before and now ask once; local panes (/learn/start + /learn/api/start) only ask once on api/start. Ruled out: adding a new /browser/learn/watch/start route or extra JSON body fields, because BrowserExtLearnHandler in browserext/service.ts is outside owns and test/r84.test.ts + static/minion-operate.test.mjs assert the exact two URLs and bodies. Watch out: standalone startRec without startApi is not used in production, and startWatchLearn/learn.mjs must dispatch rec/start before api/start.
