---
title: Opening the learned skills list must not go through the Watch/Learn button
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_bbfdd5e5
cost: { minutes: 4, tokens: 42683 }
id: l-329a0fd0
scope: repo
status: active
replaces: l-5409adba
src: agent
touches:
  - aux/packages/mission/src/assist/chat_hints.test.ts
  - aux/packages/mission/src/assist/chat_hints.ts
---

## Decided
The chat words 'show my skills' open the learned skills list on both pages without starting a recording, and the help list names them. The list shows in every mode. Start and the intro stay Apprentice only, because a recording started in another mode is cancelled by the next mode poll. A Close button exists because the panel's own toggle is hidden on the overlord page and absent on the minion page.
In the code: pageActionOf (mission/src/assist/chat_actions.ts) -> learn_list -> chat-cards.mjs learn_list -> panel.openList -> learn.mjs openList; applyModeData; CHAT_HINTS (mission/src/assist/chat_hints.ts).
## Tried and ruled out
Clicking .learn-toggle to open the panel: with an app on the canvas the click starts a recording. Mounting learn.mjs on the minion page at load: its buttons and requests were removed on purpose (R198-E).
In the code: minion-operate.mjs mounts learn.mjs on the first learn_list kheira:page-action, with alwaysShow so a recording is never invisible, and hides the toggle.
## Watch out
The minion page has no Watch/Learn panel until the list is asked for, so 'start learning' there answers 'not on this page' before that, and works after it.
