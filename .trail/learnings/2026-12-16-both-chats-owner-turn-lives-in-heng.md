---
title: "Both chats' owner turn lives in one place, mission chat/chat_turn.ts"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_5313ad93
cost: { minutes: 11, tokens: 141443 }
id: l-46a37a5f
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/chat/chat_turn.test.ts
  - aux/packages/mission/src/chat/chat_turn.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/aux-node/src/agent_control.ts
---

## Decided
The owner turn of an Agent Chat (owner-turn reports, the agent turn with step lines, the closing line on error plus the hold release, cleanReply, name prefix, "What I did", evidence note, add-on notice) is createChatTurn(ports) in aux/packages/mission/src/chat/chat_turn.ts. createMinionChat in aux-node wire_ui_minion.ts only supplies the ports and keeps its queue, K45 session file, explore/source/canvas words and commands. reportLines has its body in chat_turn.ts; agent_control.ts re-exports it. A change to how a turn answers goes in chat_turn.ts, not in a chat wiring file.
Two entries on purpose: answer() is the whole page reply, run() is an exploring turn (cleaned words + stop_reason, throws, no closing line, no hold release, no "What I did").
## Tried and ruled out
Having answer() push into the history: the generation check (D101, a reply after New chat is dropped) and saveSession(true) belong to the caller, and only a finished reply carries step lines, so answer() returns {say, finished}.
## Watch out
mission never imports aux-node: node things (holds, JEV watch and wrap, add-on status, turns) come in as ports. watch() is looked up inside the wrapped run, because the fast route registers its observer in wrap(); resolving it earlier gives the JEV no events.
Not done here: the Overlord chat does not call createChatTurn yet (cards cc5, cc6).
