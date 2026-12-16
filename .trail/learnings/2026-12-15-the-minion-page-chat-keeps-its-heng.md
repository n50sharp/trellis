---
title: "The minion page chat keeps its session over a restart, and reads its lines back from the node ledger"
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_1bbf288d
cost: { minutes: 7, tokens: 158034 }
id: l-ddf1c686
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_minion.test.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
---

## Decided
createMinionChat (aux/packages/aux-node/src/wire_ui_minion.ts) keeps {session_id, generation, used} in <stateDir>/minion-page-chat.json: New chat writes it with used:false, the first owner turn of a session writes used:true. At start a used session's last lines come from ledger.read (user_msg + assistant_msg of that session_id, pageChatLines); wireMinionPages awaits chat.ready before the page server starts. No new storage for messages, no new endpoint.

## Tried and ruled out
Without the used flag, a New chat nobody has typed in yet looks the same as a session that is gone (no ledger rows), so the fallback to minion-page would bring the old chat back after a restart. Loading in the background without awaiting ready was ruled out: the session id can still change to the fallback, and a message sent meanwhile would go to the wrong session.

## Watch out
A stored user_msg is not the owner's words: ownerWordsOf strips the follow-up lines, the fenced work note and the add-on update notice. Anything new that is put in front of the owner's words in ownerTurn must be stripped there too, or it shows as the owner's line after a restart. A secret event hides its whole turn.
Not restored: tool step lines, the 'What I did' lines, /btw notes and answers Kheira gives in code (explore, source code, approve words), because they are not assistant_msg rows of the session. An install that has no minion-page-chat.json yet starts as before (minion-page, empty) until the first owner turn or New chat.
