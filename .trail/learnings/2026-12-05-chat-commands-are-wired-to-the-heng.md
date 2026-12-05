---
title: Chat commands are wired to the live agent on both pages
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_c3d46177
cost: { minutes: 21, tokens: 82066 }
id: l-e0d8a281
scope: repo
status: active
replaces: l-0e84725e
src: agent
touches:
  - aux/packages/mission/src/assist/control.test.ts
  - aux/packages/mission/src/assist/control.ts
  - aux/packages/mission/src/assist/index.ts
  - aux/packages/mission/src/minionui/command.test.ts
  - aux/packages/mission/src/minionui/command.ts
  - aux/packages/mission/src/minionui/index.ts
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/agent-runtime/src/btw_r123.test.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/types.ts
---

Decided: the shared engine is mission/src/assist/commands.ts (parseChatCommand, runChatCommand, PendingSteers, btwPrompt). Live wiring: overlord = wire_turns.ts assistChatControl(turns) (chat.cancel / chat.steer / chat.btw to agent overlord-assist in the chat's own session sid or sid~rN) -> wire_services.ts passes assistControl -> missions.ts ctx.assistControl -> wire_ui_overlord.ts deps.control -> createAssist({control}). Minion = createMinionChat.command in wire_ui_minion.ts using deps.turns() (cancel/steer/btw on the node's agent, session minion-page...). /btw is aux socket chat.btw (api.ts) -> runtime turn.btw (loop.ts btwTurn): one-shot call on a copy of agent.state.messages cut before any unanswered tool call, no tools, only a usage event lane btw is ledgered, so the running turn never sees it. AuxTurns.steer now returns {queued} so the chat can say steer vs follow_up. Commands are their own request (POST /mission/api/assist/command): the panel intercepts them before the 'sending' guard. /stop bumps stopEpoch in createAssist so an ask in flight ends at its next step (E_CANCELLED -> 'Stopped.') and cancelAll closes approvals. Without control, /steer waits in PendingSteers and /btw runs as a turn of session sid~btw. Ruled out: sending commands as text through POST /assist (queues behind the turn). Watch out: the minion command route answers 503 if the chat has no command(); the overlord's runtime session id must match what runTurn used (runtimeSession in assist.ts).
