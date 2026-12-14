---
title: Exploring asks first unless the owner typed it on that machine
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_32f73c59
cost: { minutes: 15, tokens: 153048 }
id: l-da4b6236
scope: repo
status: active
replaces: l-87bc0202
src: agent
touches:
  - aux/packages/aux-node/src/learn_agent_watch.ts
  - aux/packages/aux-node/src/learn_explore_port.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/aux-node/src/wire_learn_explore_origin.test.ts
---

## Decided
Only the chats that are typed on a machine say so (asked_here): overlordExploreChat (wire_ui_overlord.ts, the overlord's chat for its own machine, its local minion included) and the minion page chat (wire_ui_minion.ts exploreAskInner). Everything else asks that machine's owner with a card before exploring: the overlord link (exploringTurn), an agent's app_learn start even during the owner's own chat turn, and any start with no origin. Why: a missed mark costs one extra click; a wrong mark explores someone's machine without asking. The card is in startWatchOnce (learn_agent_watch.ts, askToExplore), explore only; Watch/Learn and Learn API still start at once. The agent's call withdraws its card after agentApprovalWaitMs; a chat's card waits for the approvals limit.

## Tried and ruled out
- Reading the origin from the message text (the canvas-pane line, the 'Owner:' work note): often neither is there.
- Telling it from session_id: the overlord's own chat and the link both use chat:<sid>:<node>.

## Watch out
- A new way to start exploring asks by default; set asked_here only where the owner's own typing on that machine enters.
- One card per tab: a second start on the same tab joins the waiting one (pendingStarts), also when the second was typed on the machine.
- A test that starts exploring through the port must pass asked_here or approve the card.
- The header comment in explore_hosts.ts still says an explore request has no card (that file was not part of this change).
