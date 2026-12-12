---
title: "One mission chat is merged when read, and New chat resets all three pages"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_58243b48
cost: { minutes: 5, tokens: 178058 }
id: l-1704daf7
scope: repo
status: active
replaces: l-79655e68
src: agent
touches:
  - aux/packages/mission/src/assist/api.ts
  - aux/packages/mission/src/assist/assist.ts
---

## Decided
GET /mission/api/assist for a mission merges the 'mission', 'operate' and 'browser' chats by time, each msg_id once (handleAssist, oneHistory in aux/packages/mission/src/assist/api.ts). Each page still writes to its own session. Only the asked page's agent session is warmed, because chat speed comes first (R200): the other two are read inside assist.readOnly(). New chat on any of the three moves all three to new sessions (newChatInfo in assist.ts) and notes the old ids in assist-sessions.json as closed:<id>, so a page that still sends an old id (the side panel stores it) follows to the open chat; currentSessionId does that, so the streaming partial route (assist.partial, R200 F5) and the writes follow too. A session_id that is one of the mission's page chats (sharedSession) is merged too; any other is shown alone. Team keeps its own chat. A GET without a known screen is 400 'screen is required'.

## Tried and ruled out
A no-warm argument on history(): aux-node wire_ui_overlord.ts wraps history() and passes only three arguments, so it would pass the unit tests and still warm three sessions on the real node. Warming all three: aux-node wire_turns_r200.test.ts rightly fails. Resetting only the pressed page: the other pages' old lines came back.

## Watch out
Anything that reads a mission's other pages must go through assist.readOnly() or it warms them. Confirm-card lines from before New chat are hidden in api.ts (closedLinesOf) because chat_actions.ts cannot clear them. working, steps and the live partial text are still per page: a reply being written on Operate shows word by word on Operate only; the other pages get it when it is saved. The minion page needs none of this: minionui/ui.ts missionChat() is already per mission.
