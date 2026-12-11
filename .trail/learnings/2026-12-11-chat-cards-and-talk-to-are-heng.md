---
title: "Chat cards and Talk to are separate modules, and a late Talk to list leaves the chat scrolled up"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_a656e651
cost: { minutes: 1, tokens: 4612 }
id: l-6c4a2076
scope: repo
status: active
replaces: l-49a3f8ce
src: agent
touches:
  - aux/packages/mission/static/chat-cards.mjs
  - aux/packages/mission/static/talk-to.mjs
---

## Decided
- aux/packages/mission/static/chat-cards.mjs draws everything inside the chat log. The panel calls one entry point, createChatCards(deps).render(messages, {working, liveSteps}). New card types go there (R198 card A). node() lives there too; talk-to.mjs imports it.
- aux/packages/mission/static/talk-to.mjs owns the Talk to pull-down, its lists and events (createTalkTo; R198 card C). assist-panel.mjs reads it through getters (current, targets, minionAgents, loadedAt) and keeps polling and sending.
- It was a pure move: DOM markup and requests are unchanged.

## Tried and ruled out
- Moving the 'Talk to' row and its label wrapper into talk-to.mjs: mission/src/ui/r89.static.test.ts reads assist-panel.mjs as TEXT and wants setAttribute("aria-label", "Talk to") and field("Talk to", sel) in it. So the panel passes showSelect(sel) to createTalkTo. To move that, change the test in the same card.
- Blaming the split for before/after screenshots that differed: the chat can load up to 90 px above the bottom when GET assist/talk answers after GET assist, because the Talk to row and @ hint appear after the log was scrolled. The old single-file panel does the same. Not fixed here (a move only).

## Watch out
- Every new import under assist-panel.mjs needs a line in PAGES in aux-node/src/minion_pages.ts or the minion chat 404s. minion_pages.test.ts now walks the minion pages' import graph.
- minion-operate.html still has two script tags that 404 on a minion: minion-terminal.mjs (no such file) and context-meter.mjs (not in PAGES). The new test skips exactly those two by name.
- node --check does not catch a name left in the wrong module after a move (a missing export got through it); tsc --allowJs --checkJs on the static .mjs files does, compare its output before and after.
- A before/after screenshot compare of the chat needs a fixed fetch order, or it differs by chance: shoot.mjs (SLOW=talk or SLOW=history) in the mission docs folder, ux/v112/r198-0.
