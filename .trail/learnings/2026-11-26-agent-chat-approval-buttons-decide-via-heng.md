---
title: Agent Chat approval buttons decide via the canvas route
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_62ed9b76
cost: { minutes: 3, tokens: 71151 }
id: l-d543a400
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/agent_control.ts
  - aux/packages/mission/src/assist/approvals.ts
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/assist-panel.test.mjs
---

Decided: assist-panel.mjs decideApproval POSTs /canvas/approvals/<id> {decision,node?} first (the core decides as human:<login>, forwards to the owning node via decideRemote); only on 404 (a bare minion page with no canvas route) it falls back to the node-local /mission/api/assist/approval. A non-404 refusal shows the core's message and keeps the buttons. Ruled out: the aux-node approvals.decide over the aux socket as the main path - the aux principal is refused (admin only, core api.go MethodPermissions), so it 502s and the gate would wait out approvalWaitMs; agent_control.ts now words that failure ('decide it in Plan & approvals'). This replaces the earlier learning's claim that the chat decides through approvals.decide. Watch out: the static assist-panel tests DO run in the accept command (mission/src/ui/assist-panel.static.test.ts imports them), so the reviewer's low finding was mistaken. Still unproven live: the node-id is not sent, so decideRemote tries every active node.
