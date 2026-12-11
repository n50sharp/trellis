---
title: Typing or saying approve presses the one card that waits in that chat
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_d340b1c7
cost: { minutes: 19, tokens: 190158 }
id: l-77a1347e
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_approve_words_r202.test.ts
  - aux/packages/mission/src/assist/approve_by_words_r202.test.ts
  - aux/packages/mission/src/assist/mission_words.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/mission/src/assist/api.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/src/assist/approvals.ts
  - aux/packages/mission/src/assist/chat_actions.ts
  - aux/packages/mission/src/chat/task_context.ts
---

## Decided
A fixed word list (never a model) answers a waiting approval before any agent turn, only when exactly one card waits in the chat the words were typed in. Two or more: name them, decide nothing. None: the words are an ordinary message. A bare no is not an answer. A step number that is not the waiting step's decides nothing, so the wrong step is never approved. Same idea as Hermes gateway/run_busy.py: bare yes only counts while an approval blocks, and it never queues behind the turn that waits for it.

The minion page needs the check twice: its own chat (createMinionChat.ask) and its mission chats, which the page route only ever steers to the running task. The mission one is a handler in front of that route (createMinionMissionWords), because the route file was not this card's.

## Tried and ruled out
Saving the owner line and answer into assist.json like other coded answers: the chat engine exposes no method for it and its file was not this card's. They are kept in memory per chat (api.ts keepWordLines), like the destructive-words lines, so a restart forgets them; the card's own Approved state is what matters.

## Watch out
A card that waits on another machine (approval.node) is decided by the core when its button is clicked; aux cannot do it, so words only say to click. Destructive-words confirm cards stay click-only.
In the code: aux/packages/mission/src/assist/mission_words.ts approvalWordOf; api.ts answerByWords, approvalsOfMission; aux/packages/aux-node/src/wire_ui_minion.ts createMinionMissionWords, peekBody.
