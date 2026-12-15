---
title: The review card is drawn once in the chat cards; the minion page and the add-on need more to show it
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_df2be8e3
cost: { minutes: 1, tokens: 2376 }
id: l-6368b011
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/chat-cards.mjs
---

## Decided
- The Keep / Drop / Save card of a review is drawn ONCE, in aux/packages/mission/static/chat-cards.mjs (createChatCards: reviewEntry, reviewAct, readReviews; exported reviewOpResult). The overlord page (operate.mjs) and the minion page (minion-operate.mjs) both draw their chat through assist-panel.mjs -> createChatCards().render(), so the page modules need no code for it.
- The card is read (GET <base>/assist/learn-reviews) only when an agent line contains REVIEW_WORDS 'Keep or Drop each one' (the answer of assist/source_chat.ts and learn/ops_review.ts reviewText both say it), once per msg_id, and again after every press. An ordinary chat sends no extra request (approvals_r197 and chat_cards_r198 tests count fetch calls). Changing that answer's words breaks the card: keep them in step.
- Placement: the newest review whose at <= the answer's at, not already shown under an earlier answer, goes right under that answer (the review begins before the answer is pushed).
- The rules are the server's only: the card sends every press (Keep on a failed op too) and shows the server's sentence in the panel's error line. A saved or closed review shows the app name and the server's result text, no buttons.
- Tests: the K21 block of chat-cards.test.mjs runs the real createSourceReviews behind handleLearnReviewHttp on a real socket and mounts the real overlord page (mountOperate) and minion page (mountMinionOperate) with the real mountAssist.

## Tried and ruled out
- Reading learn-reviews on every render: breaks tests that count fetch calls and adds a request to every chat.
- A copy of the card in the add-on side panel: one card is the owner rule. The add-on bundle (browser-ext/scripts/build.mjs) ships only browser-ext/static and browser-ext/src/*.ts, and the add-on's MV3 CSP forbids loading the node's chat-cards.mjs at run time.

## Watch out
- The card needs the two routes on the server the chat talks to. The overlord serves them through wire_services.ts (learn wiring + bindLearnOps on the mission routes). The minion page server (aux-node/src/minion_pages.ts) serves them only if something in its chain answers /mission/api/assist/learn-reviews and /learn-review; the reuse is handleLearnReviewHttp(minionSourceChat().reviews, ...) in the restart composeHttp list of aux-node/src/wire_ui_minion.ts. Without it the chat says 'The Keep or Drop card did not load: not found.'.
- For the add-on side panel to show the same card, build.mjs has to ship the shared card into the add-on (and manifest.json version goes up so the owner reloads it).
