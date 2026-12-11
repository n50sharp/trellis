---
title: "R198-P chat panel removes Steps and New chat buttons, moves mic inside box"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_b379de7f
id: l-2fa4f8dd
scope: repo
status: active
src: agent
---

Decided: removed .assist-verbose-toggle and .assist-new-chat from assist-panel.mjs, wrapped .assist-input and .assist-voice-talk in .assist-input-box, converted talkBtn to an SVG icon with aria-label/title via syncTalkBtn/micIcon, set .assist-mention-hint to the sentence hints, and put the new box/hint styles in chat.css loaded via ensureCss(). Ruled out: editing chat-cards.mjs or assist-panel.css (owned by other cards); instead assist-panel.mjs listens for kheira:page-action on doc so 'new chat' and 'hide/show the steps' words still trigger newChat() and setVerbose() without buttons. Watch out: declare top-level constants like HINT_PHRASES before mountAssist() calls drawMentionHint() to avoid TDZ ReferenceError; card E must whitelist chat.css in aux-node/src/minion_pages.ts.
