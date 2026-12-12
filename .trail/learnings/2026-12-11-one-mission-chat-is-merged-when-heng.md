---
title: "One mission chat is merged when read, not when saved"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_58243b48
cost: { minutes: 7, tokens: 103455 }
id: l-13c42457
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/one_chat_per_mission_r203c.test.ts
  - aux/packages/mission/src/assist/api.ts
---

## Decided
GET /mission/api/assist with a mission and no session_id merges the 'mission', 'operate' and 'browser' chats by time, each msg_id once (handleAssist and oneHistory in aux/packages/mission/src/assist/api.ts), including the destructive-words and approve/deny lines api.ts keeps per page. Writes and assist.json keys are unchanged, so nothing needs migrating. A GET without a known screen is 400 'screen is required': it used to read the key assist-null-<mission>. Team keeps its own chat.

## Tried and ruled out
One stored key for all three pages: needs assist.ts (sessionId) and a migration of saved chats. The minion page needs no change: minionui/ui.ts missionChat() is already per mission.

## Watch out
assist.history() also warms the session it reads, so opening a mission now warms up to three agent sessions, once each; a read-only option in assist.ts would stop that. New chat resets only the page it was pressed on: a GET without session_id still lists the other two pages' older lines. A page that sends session_id (after New chat) sees that session alone. working and steps are still per page.
