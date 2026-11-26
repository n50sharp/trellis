---
title: Agent Chat owner requests pass the gate; other approvals get chat buttons
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_62ed9b76
cost: { minutes: 10, tokens: 195704 }
id: l-51f114d3
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/controller/act.ts
  - aux/packages/pane/src/controller/pane.ts
  - aux/packages/aux-node/src/minion_pages.ts
---

Decided: OwnerTurns (pane/src/controller/owner_turns.ts) is begun by createMinionChat.ask (wire_ui_minion.ts) around the agent turn; PaneActor.setModeGate wrapper turns any gate decision (draft, confirm) into allow with rule owner_chat_request while that agent has an open owner turn, and confirmBatch skips its probe. Keyed by agent id, not session: the pane action carries the agent, not the chat session (tools/src/pane.ts is not ours). So a mission task turn of the SAME agent running at the same time also passes: watch out. Irreversible-class approvals (classification APPROVAL, not the gate) still escalate, now visibly. Approvals: PaneActor.approve announces pending/approved/denied/expired/timeout through onApprovalNotice (ControllerOptions); mission/src/assist/approvals.ts (createChatApprovals) turns them into chat messages with an approval field; the assist panel draws Approve/Deny and POSTs /mission/api/assist/approval (route in assist/api.ts and in aux-node minion_pages.ts before ui.handle); decide calls core approvals.decide {id: request_id}, which releases the waiting escalation.status poll at once. The panel polls GET assist every 1.5 s while a turn runs, merging only approval messages (the overlord stores the owner line after the turn, so a full refresh would drop the local one). Reply report: PaneActor.step records ActionReport per step into the open owner turn; reportLines appends 'What I did' and the page url/title to the chat answer. Wired once in main.ts (createAgentControl -> startPanes agentControl + wireMinionPages control). Ruled out: editing minionui/ui.ts (not owned): history() and the extra route live in aux-node instead. Not done: the overlord assist (no tools) has no owner turns; only the route and the dep exist there. Watch out: approvals.decide is admin-only by peer credentials; if the aux user is not the core owner, Approve answers 502 and the approval stays pending, which the orchestrator must see on the live minion.
