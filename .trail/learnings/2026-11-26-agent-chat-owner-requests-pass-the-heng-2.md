---
title: Agent Chat owner requests pass the gate; approvals via canvas route
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_62ed9b76
cost: { minutes: 1, tokens: 3178 }
id: l-7a156625
scope: repo
status: active
replaces: l-51f114d3
src: agent
touches:
  - aux/packages/aux-node/src/agent_control.ts
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/assist-panel.test.mjs
---

Still true: OwnerTurns (pane/src/controller/owner_turns.ts) is begun by createMinionChat.ask (wire_ui_minion.ts); PaneActor.setModeGate turns a draft/confirm gate decision into allow with rule owner_chat_request while that agent has an open owner turn; pending approvals are announced by the controller (onApprovalNotice -> createChatApprovals in mission/src/assist/approvals.ts) and shown with Approve/Deny; after approvalWaitMs the chat says it timed out; reportLines gives the 'what I did' reply. CORRECTED: the buttons do NOT rely on the node's approvals.decide (the aux principal is refused by the core, admin only). assist-panel.mjs decideApproval POSTs /canvas/approvals/<id> first (decided as human:<login>, forwarded to the owning node by decideRemote) and falls back to /mission/api/assist/approval (node-local approvals.decide, now with a clear error) only when that route 404s. Static assist-panel tests run through mission/src/ui/assist-panel.static.test.ts. Unproven live: node id is not sent, so decideRemote tries every active node.
