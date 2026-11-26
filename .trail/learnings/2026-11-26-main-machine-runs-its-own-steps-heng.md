---
title: Main machine runs its own steps
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_9ecd4077
cost: { minutes: 3, tokens: 77786 }
id: l-28b97cf4
scope: repo
status: active
src: agent
---

Reworked two review gaps. (1) Agent Chat panel: assist-panel.mjs mountAssist takes opts.getCanvas and sends payload.canvas; operate.mjs canvasPanes() builds it from the two pane pickers (node\0pane_id key, app from ownerPanes) so a minion pane on the canvas routes via pane_route.ts. (2) fleet.ts startOverlord: planning could name the overlord (plan_self.ts) but dispatch used only fleet.status minions, so the step was skipped forever. Now, when ctx.paneController and ctx.agents exist, dispatch lists the overlord as an online node (scopes work), fleet.send to its own id goes to a local TaskRunner (agent worker, else first), and the runner's task.* loop back through consumeTaskEvent (selfSender) instead of fleet.send. Ruled out ledgerFirstSender for the loopback: it would double the ledger events consumeTaskEvent already writes. Watch out: self id comes from fleet.status node_id else hello.node_id; a step finishes in state review, not done; mission-runner app opening is not wired for self steps.
