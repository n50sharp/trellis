---
title: "every assist state file is written atomically, not only the chat store"
author: Heng
date: 2026-12-05
branch: main
id: l-262a21c6
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/assist.ts
---

Decided: postMissionChatLine (the mission agent's chat lines, e.g. 'a minion did not answer'), saveSessions (assist-sessions.json) and the usage file in mission/src/assist/assist.ts now write a temp file and rename it, like fileStore.write (ed2c0d20). Watch out: every reader maps a parse error to {}, so a plain writeFile read mid-write loses the chat history or sends chats to an empty default session. The flaky missions_abilities 'minion does not answer' test (Unexpected end of JSON input) came from postMissionChatLine. Test: assist_store_atomic.test.ts.
