---
title: Chat frame of a reply is drawn client-side; the stored text keeps the name and the What I did list
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_5e3c1d5d
cost: { minutes: 15, tokens: 322663 }
id: l-24713304
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/voice.mjs
  - aux/packages/mission/static/assist-panel.css
  - aux/packages/mission/static/chat-cards.mjs
  - aux/packages/aux-node/src/wire_ui_minion.test.ts
  - aux/packages/mission/src/ui/reply_frame.static.test.ts
  - aux/packages/mission/src/kanban/fakedom.ts
---

## Decided
- The server's reply text is unchanged: applyNamePrefix and chat_turn.ts 'What I did' still write it, because plain-text channels, voice and the POST/poll de-dup (findAgentReplyForQuestion matches by text) read that text. chat-cards.mjs takes the name off for the header (splitSpeaker) and drops the list (withoutDidList) only when it draws the Steps fold, so with /verbose off the list still shows.
- The name to strip is only one the page knows: msg.agentName, the Talk to header name, or GET <base>/welcome name (read once, lazily). No guessing from 'Word:' because 'Note:' and 'Route found:' are ordinary reply openings.
- Talk: voice.mjs spokenText (first paragraph, table first line, Markdown off) gets the agent's name from document.documentElement.dataset.agentName, which chat-cards.mjs sets; splitSentences has no other way to know it.

## Tried and ruled out
- Stripping the prefix on the server for the page: ui.ts POST answers and assist.ts history are separate paths, and the POST copy would show a different text than the poll's copy (duplicate bubbles).

## Watch out
- splitSentences now says only the first paragraph, for announcements and voice.say too, not just replies.
- The add-on side panel (browser-ext sidepanel_api.ts) has its own step fold and label ('N steps') and was not changed; stepGroups in chat-cards.mjs is the page's copy of its failed-first grouping.
- static/assist-panel.test.mjs R124 pinned the old '7 steps' label and old line order; it was outside this card's owns and was not edited by this card.
