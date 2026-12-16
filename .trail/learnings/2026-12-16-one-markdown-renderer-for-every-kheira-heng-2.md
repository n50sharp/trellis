---
title: "One markdown renderer for every Kheira chat, copied from Hermes"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_836ff0cb
cost: { minutes: 5, tokens: 88742 }
id: l-57dbe9db
scope: repo
status: active
replaces: l-3cbb8985
src: agent
touches:
  - aux/packages/browser-ext/src/sidepanel_review.test.ts
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/browser-ext/scripts/build.mjs
  - aux/packages/mission/static/chat-cards.mjs
  - aux/packages/browser-ext/test/build.test.ts
---

## Decided
Agent replies are drawn by drawReply in aux/packages/mission/static/chat-cards.mjs, which loads chat-render.mjs: Hermes' markdown renderer and DOMPurify boundary copied over (owner, 16 Dec: copy instead of reinventing), DOMPurify verbatim in chat-render-purify.mjs. chat-cards renderMessage (overlord, minion page, mission chats through assist-panel.mjs), the assist-panel partial bubble and browser-ext sidepanel.ts all call drawReply; do not add another renderer. Approval messages and owner messages stay plain text on purpose: the owner must read exactly what they approve.
Changed from Hermes: no images or MEDIA tags (a remote img would make the owner's browser fetch it), no secret redaction, a paragraph keeps its line breaks, DOMPurify returns a fragment with a tag allowlist (no innerHTML).
## Tried and ruled out
highlight.js was not copied (190 KB, not needed for tables, bold, lines). A static import of chat-render.mjs: a server or add-on build that does not ship the file would lose the whole chat, so chat-cards.mjs imports it dynamically and falls back to plain text.
## Watch out
A new file in mission/static is NOT automatically available: the minion page serves only the allowlist in aux-node/src/minion_pages.ts (test N14 walks dynamic imports too), and the add-on ships only the copy list in browser-ext/scripts/build.mjs. Both list chat-render.mjs and chat-render-purify.mjs; add any further import of theirs to both. The add-on build tests in browser-ext/src copy their own list of mission files into a temp dir first, so a new file goes into those lists as well.
NOT done: the minion page server (mission/src/minionui/ui.ts) has no /mission/api/assist/partial route; the side panel polls it and stops on 404, so replies from a minion do not stream until that route exists.
Node tests have no DOM, so DOMPurify never runs in them: they swap it with useSanitizer. Ryzen has no headless Chrome. A change to the sanitiser options needs a look in a real browser; this branch has not had one.
