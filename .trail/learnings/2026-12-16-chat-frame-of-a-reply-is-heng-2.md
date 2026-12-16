---
title: Chat frame of a reply is drawn client-side; stored text keeps the name and the What I did list
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_5e3c1d5d
cost: { minutes: 1, tokens: 40496 }
id: l-3f62a6e2
scope: repo
status: active
replaces: l-24713304
src: agent
---

## Decided
- The server's reply text is unchanged: applyNamePrefix and chat_turn.ts 'What I did' still write it, because plain-text channels, voice and the POST/poll de-dup (findAgentReplyForQuestion matches by text) read that text. chat-cards.mjs takes the name off for the header (splitSpeaker) and drops the list (withoutDidList) only when it draws the Steps fold, so with /verbose off the list still shows.
- The name to strip is only one the page knows: msg.agentName, the Talk to header name, or GET <base>/welcome name. No guessing from 'Word:' because 'Note:' and 'Route found:' are ordinary reply openings.
- Talk: voice.mjs spokenText (first paragraph, table first line, Markdown off) gets the agent's name from document.documentElement.dataset.agentName, which chat-cards.mjs sets.

## Tried and ruled out
- Stripping the prefix on the server for the page: ui.ts POST answers and assist.ts history are separate paths, and the POST copy would show a different text than the poll's copy (duplicate bubbles).

## Watch out
- splitSentences says only the first paragraph, for announcements and voice.say too, not just replies.
- NOT done: the add-on side panel (browser-ext sidepanel_api.ts) keeps its own step fold and 'N steps' label; stepGroups in chat-cards.mjs is the page's copy of its failed-first grouping.
- static/assist-panel.test.mjs R124 pins the fold label 'Steps (3)' and the failed-first line order (first opened line 'typed into an item'); a change to either breaks it.
