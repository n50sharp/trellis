---
title: "Chat commands: live wiring adapters live in mission, aux-node only plugs them in"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_c3d46177
cost: { minutes: 16, tokens: 48468 }
id: l-0e84725e
scope: repo
status: active
replaces: l-708d083e
src: agent
touches:
  - aux/packages/agent-runtime/src/btw_r123.test.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/types.ts
  - aux/packages/agent-runtime/src/usage.ts
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/browser-ext/src/sidepanel_api.ts
  - aux/packages/browser-ext/src/sidepanel_r123.test.ts
  - aux/packages/browser-ext/static/sidepanel.css
  - aux/packages/browser-ext/static/sidepanel.html
  - aux/packages/mission/src/assist/api.ts
---

Decided: the gap the reviewer found (nothing passed AssistDeps.control, MinionChat.command missing, so /steer /stop /btw did not reach the running turn in the built product) is closed by two tested adapters in owned code: assistControlFromTurns(turns, agent) in mission/src/assist/control.ts (AssistControl for createAssist) and createMinionChatCommand({...}) in mission/src/minionui/command.ts (MinionChat.command: runChatCommand + the chat's own log, side notes flagged with ChatMessage.side). Both take an AuxTurns-shaped port (cancel, steer, optional btw), so aux-node needs one line each. Ruled out: editing wire_ui_overlord.ts, wire_ui_minion.ts, wire_turns.ts, api.ts from this card (outside owns). Watch out: aux-node must still (1) pass control: assistControlFromTurns(turns, 'overlord-assist') to createAssist in wire_ui_overlord.ts, (2) set command: createMinionChatCommand({agent, sessionId, running, push, history, turns, pending}) in createMinionChat (wire_ui_minion.ts) and put pending.take() in front of the next prompt, (3) add a chat.btw bus call to api.ts/AuxTurns.btw that calls turn.btw; without (3) /btw falls back to a side session (works, but is one ordinary turn). AuxTurns.steer must return 'steer'|'follow_up' (chat.steer already returns queued) or /steer on an idle chat says 'steering:' instead of 'kept for the next turn'.
