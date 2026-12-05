---
title: Chat commands /new /stop /steer /btw share one engine
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_c3d46177
cost: { minutes: 15, tokens: 243553 }
id: l-708d083e
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/commands.ts
  - aux/packages/mission/src/assist/api.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/aux-node/src/api.ts
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/browser-ext/src/sidepanel.ts
---

Decided: one parser+engine in mission/src/assist/commands.ts (parseChatCommand, runChatCommand, PendingSteers, btwPrompt) used by createAssist.command() (overlord, POST /mission/api/assist/command in assist/api.ts), the minion page route in minionui/ui.ts (MinionChat.command), the static panel (assist-panel.mjs runChatCmd) and the add-on (sidepanel.ts runChatCommandInPanel). Commands are their own request, answered at once: the panel intercepts them BEFORE the 'sending' guard in submitPrompt, and updateSend keeps Send on for a command. /btw is runtime turn.btw (agent-runtime loop.ts btwTurn): a one-shot model call on a copy of agent.state.messages (cut before any tool call without result), no tools run, nothing ledgered except a usage event with lane btw, so the running turn never sees it. Without control.btw, assist falls back to runTurn in a separate session 'sid~btw' with the chat as prompt. /steer uses turn.steer; without a steer port the text waits in PendingSteers and prefixes the next prompt. /stop bumps stopEpoch so an ask already in flight stops at its next step (E_CANCELLED -> 'Stopped.') and cancelAll closes approvals. Side messages carry side:true and are filtered from the memory/carried history of later prompts. Ruled out: sending commands through POST /assist as text (would queue behind the turn and be filed as normal chat). Watch out: the live link needs wiring in aux-node (not in this card's owns): AssistDeps.control (cancel/steer/btw -> bus turn.cancel/turn.steer/turn.btw with the runtime session id sid or sid~rN) in wire_ui_overlord.ts, and MinionChat.command in createMinionChat (wire_ui_minion.ts). Until then /steer waits for the next turn, /btw runs as a side session, and the minion route answers 503.
