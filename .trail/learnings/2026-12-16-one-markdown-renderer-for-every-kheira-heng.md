---
title: "One markdown renderer for every Kheira chat, copied from Hermes"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_836ff0cb
cost: { minutes: 22, tokens: 336233 }
id: l-3cbb8985
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/src/sidepanel_api_flow.test.ts
  - aux/packages/browser-ext/src/sidepanel_status.test.ts
  - aux/packages/mission/src/ui/chat_render.static.test.ts
  - aux/packages/mission/static/chat-render.test.mjs
  - aux/packages/mission/static/chat-cards.mjs
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/mission/static/assist-panel.mjs
---

## Decided
Agent replies are drawn by drawReply in aux/packages/mission/static/chat-cards.mjs, which loads chat-render.mjs: Hermes' markdown renderer and DOMPurify boundary copied over (owner, 16 Dec: copy instead of reinventing), DOMPurify verbatim in chat-render-purify.mjs. chat-cards renderMessage (overlord, minion page, mission chats through assist-panel.mjs), the assist-panel partial bubble and browser-ext sidepanel.ts all call drawReply; do not add another renderer. Approval messages and owner messages stay plain text on purpose: the owner must read exactly what they approve.
Changed from Hermes: no images or MEDIA tags (a remote img would make the owner's browser fetch it), no secret redaction, a paragraph keeps its line breaks, DOMPurify returns a fragment with a tag allowlist (no innerHTML).
## Tried and ruled out
highlight.js was not copied (190 KB, not needed for tables, bold, lines). A static import of chat-render.mjs: a server or add-on build that does not ship the file would lose the whole chat, so chat-cards.mjs imports it dynamically and falls back to plain text.
## Watch out
A new file in mission/static is NOT automatically available: the minion page serves only the allowlist in aux-node/src/minion_pages.ts (test N14 walks dynamic imports too), and the add-on ships only the copy list in browser-ext/scripts/build.mjs. This card did not own either file, so chat-render.mjs and chat-render-purify.mjs still have to be added to both; until then those two surfaces show plain text.
The minion page server (mission/src/minionui/ui.ts) has no /mission/api/assist/partial route; the side panel polls it and stops on 404, so replies from a minion do not stream until that route exists.
Node tests have no DOM, so DOMPurify never runs in them: they swap it with useSanitizer. Ryzen has no headless Chrome. A change to the sanitiser options needs a look in a real browser.
