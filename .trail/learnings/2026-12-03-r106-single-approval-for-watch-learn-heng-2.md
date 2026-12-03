---
title: "R106: Single approval for Watch/Learn on browser_ext tabs"
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_c043203a
id: l-93ecada2
scope: repo
status: active
replaces: l-12e0683c
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/assist/approvals.ts
  - aux/packages/browser-ext/src/sidepanel_api.ts
  - aux/packages/mission/static/learn.mjs
---

Decided: coalesce startRec + startApi in aux/packages/aux-node/src/wire_learn.ts (createLearnWiring / ext.setLearnHandler) using a per-pane watchApprovals map with task_id learn-rec:<pane>:<seq> (wording via watchLearnApprovalText) and a one-shot preapprovedApi set consumed by ports.approve during that same start. Keeping the learn-rec: prefix is required because runApprovalKind in aux/packages/mission/src/assist/approvals.ts only matches /^learn-(api|rec):/; using any other prefix misclassifies the approval as 'run' and formats the chat card with 'I will wait 0 s.' instead of 'It waits until you answer'. Approving starts both rec and api; denying starts neither; a later separate startApi asks again. In aux/packages/browser-ext/src/sidepanel_api.ts (startWatchLearn) and aux/packages/mission/static/learn.mjs (start when isExtPane), await Promise.resolve() between dispatching rec/start and api/start so rec/start registers watchApprovals before api/start arrives (note: this orders JS microtasks, not HTTP request arrival order if the two requests race on the wire). Checked Operation/minion pages (learn.mjs): browser_ext panes called both /browser/learn/rec/start and /browser/learn/api/start so they also asked twice before and now ask once; local panes (/learn/start + /learn/api/start) only ask once on api/start. Ruled out: adding a new /browser/learn/watch/start route or renaming the task_id prefix to learn-watch:.
