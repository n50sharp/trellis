---
title: "A mission chat's helper is refused pane actions on another machine by wrapping the pane tools"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_3f7ed587
cost: { minutes: 11, tokens: 212201 }
id: l-4330f02e
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/pane-host.test.ts
  - aux/packages/mission/src/assist/r194_no_cross_talk.test.ts
  - aux/packages/agent-runtime/src/pane-host.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
---

## Decided
A mission chat's helper is stopped from acting on another machine's pane by a wrapper around the registered pane tools: agentPaneTools / agentAppLearnTools in aux/packages/agent-runtime/src/pane-host.ts wrap each ToolSpec.run (onMissionMachine). Why there: CorePaneHost methods get a session id but cannot ask the node anything, while ToolSpec.run gets ToolContext.core.busRequest.
The machine travels AssistTurnOptions.machine (mission assist.ts) -> noteChatMachine (aux-node wire_ui_overlord.ts) -> answered on the existing bus method fleet.take_work with {session_id, chat_machine: true}.
The owner's line `Could not do it: <kind> on <node>. refused: ...` is built in assist.ts from the turn's tool events (summary after `E_FORBIDDEN `).
pane_open is refused when the machine is another node, and allowed when the machine is this node but no tab could be read: opening a page is how that chat gets a tab.

## Tried and ruled out
- turn.run `mission` for the chat: it needs a task_id, switches mission_finding on and turns ownerChat off in loop.ts.
- A new bus method: TOOL_BUS_METHODS in session_store.ts is a closed allowlist; fleet.take_work is already on it and already keyed by session id.
- A guard inside CorePaneHost.act next to tabGuard: it has no way to learn the chat's machine, and desktop act carries no session id.

## Watch out
- A new pane tool that changes anything must be added to paneDoing in pane-host.ts, or a mission chat can use it on the wrong machine.
- pane_act kind wait with non-wait steps in `actions` runs those steps as a batch: do not exempt by kind alone.
- The guard fails closed: if the bus call fails, the helper's acting pane calls answer E_UNAVAILABLE.
- The node's map of session -> machine is in memory, set at the start of each helper turn and kept after it (a queued steer runs on in the session).
- Not covered: the terminal or other non-pane tools, and pane reads (pane_snapshot, pane_list stay open on purpose). Not verified on a live two-machine fleet; unit tests only.

In the code: aux/packages/agent-runtime/src/pane-host.ts (paneDoing, machineRefusal, onMissionMachine), aux/packages/mission/src/assist/assist.ts (ChatMachine, refusalSeen), aux/packages/aux-node/src/wire_ui_overlord.ts (chatMachines).
