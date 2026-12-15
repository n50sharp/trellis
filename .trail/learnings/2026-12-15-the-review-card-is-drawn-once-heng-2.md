---
title: The review card is drawn once and shipped into the add-on; the minion page answers its routes
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_df2be8e3
cost: { minutes: 1, tokens: 2060 }
id: l-e66662ee
scope: repo
status: active
replaces: l-6368b011
src: agent
touches:
  - aux/packages/mission/static/chat-cards.mjs
---

## Decided
- The Keep / Drop / Save card of a review is drawn ONCE: createReviewCards in aux/packages/mission/static/chat-cards.mjs (readReviews, reviewAct, reviewEntry; under(messages) gives msg_id -> the card right under that answer). createChatCards().render() uses it, so the overlord page (operate.mjs) and the minion page (minion-operate.mjs) get it through assist-panel.mjs with no page code.
- The add-on side panel draws the same card: browser-ext/src/sidepanel_review.ts createSidepanelReviews imports "../../mission/static/chat-cards.mjs" and wraps doFetch with the node origin and the add-on's Bearer token (sidepanel_api.ts authHeaders, now exported). browser-ext/scripts/build.mjs copies chat-cards.mjs and page-kit.mjs into the add-on and rewrites that import to "./chat-cards.mjs". sidepanel.ts renderChat appends cards.get(item.key) after each bubble (ChatItem.key is the msg_id). Styles: static/sidepanel.css .assist-msg-review rules (the card's buttons carry the pages' .btn class names).
- The minion page answers GET /mission/api/assist/learn-reviews and POST /mission/api/assist/learn-review: handleLearnReviewHttp(minionSourceChat().reviews, ...) in the restart composeHttp list of aux-node/src/wire_ui_minion.ts (minionSourceChat is exported for the test). The overlord already served them (wire_services.ts learn wiring).
- The card is read only for an answer containing REVIEW_WORDS 'Keep or Drop each one' (source_chat.ts and learn/ops_review.ts reviewText say it), once per msg_id and again after every press. The rules are the server's: every press is sent and a refusal shows the server's sentence.

## Tried and ruled out
- createSidepanelReviews in sidepanel_api.ts: index.ts re-exports that file, so anything loading @trellis/browser-ext by name would pull a path outside the package. Its own file, not in index.ts.
- A copy of the card in the add-on: one card is the owner rule; MV3 CSP also forbids loading the node's chat-cards.mjs at run time, hence shipping it in the bundle.
- Reading learn-reviews on every render: adds a request to every chat and breaks tests that count fetch calls.

## Watch out
- NOT done here: the add-on version (static/manifest.json) was not raised. mission/src/browserext/browserext.test.ts D63 keeps it equal to CURRENT_EXT_VERSION in mission/src/browserext/service.ts, which this card does not own; the release raises both (build.mjs --version also stamps it). The owner must reload the add-on after the release that carries this.
- chat-cards.mjs and page-kit.mjs must stay free of other imports, or build.mjs must ship those too (sidepanel_review.test.ts builds the add-on into a temp folder and loads the built sidepanel_review.js, so a missing file fails there).
- Changing the answer words 'Keep or Drop each one' breaks the card on all three surfaces.
