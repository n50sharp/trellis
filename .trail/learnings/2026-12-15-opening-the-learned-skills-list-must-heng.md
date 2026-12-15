---
title: Opening the learned skills list must not go through the Watch/Learn button
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_bbfdd5e5
cost: { minutes: 15, tokens: 188998 }
id: l-5409adba
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/learn.test.mjs
  - aux/packages/mission/src/assist/chat_actions.ts
  - aux/packages/mission/static/chat-cards.mjs
  - aux/packages/mission/static/chat-cards.test.mjs
  - aux/packages/mission/static/learn.mjs
  - aux/packages/mission/static/minion-operate.html
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/src/assist/chat_actions.test.ts
  - aux/packages/mission/src/ui/chat_cards.static.test.ts
  - aux/packages/mission/static/minion-operate.test.mjs
---

Decided: the chat words 'show my skills' (chat_actions.ts pageActionOf -> learn_list) reach learn.mjs openList through panel.openList (chat-cards.mjs learn_list). The list shows in every mode; Start and the intro stay Apprentice only, because a recording started in another mode is cancelled by the next mode poll (applyModeData). A Close button was added because the panel's own toggle is hidden (overlord) or absent (minion).
Ruled out: clicking .learn-toggle to open the panel - with an app on the canvas the click starts a recording. Mounting learn.mjs on the minion page at load - its buttons and requests were removed on purpose (R198-E); minion-operate.mjs mounts it on the first learn_list kheira:page-action, with alwaysShow so a recording is never invisible, and hides the toggle.
Watch out: the minion page still has no Watch/Learn panel until the list is asked for, so 'start learning' there answers 'not on this page' before that (unchanged); after it, it works. NOT done: the help list (mission/src/assist/chat_hints.ts CHAT_HINTS, and its 6-line count in chat_hints.test.ts) does not name 'show my skills' yet - neither file was in the card's owns.
