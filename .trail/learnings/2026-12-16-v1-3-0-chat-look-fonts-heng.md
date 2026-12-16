---
title: "v1.3.0 chat look: fonts, bubbles, composer strip"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_b25161c5
cost: { minutes: 9, tokens: 190730 }
id: l-b365a673
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/src/sidepanel.test.ts
  - THIRD_PARTY_NOTICES.md
  - aux/packages/mission/static/assist-panel.css
  - aux/packages/browser-ext/static/sidepanel.css
  - aux/packages/browser-ext/static/ember.css
---

## Decided
- Space Grotesk and JetBrains Mono (latin woff2 from Google Fonts, hashes in THIRD_PARTY_NOTICES.md) are files in aux/packages/browser-ext/static/fonts/ (build.mjs copies static/ whole, so the zip needs no change) and data: URLs inside aux/packages/mission/static/assist-panel.css.
- Text size 12/13/14 is mountTextSize in browser-ext/src/sidepanel_text_size.ts: it sets data-text-size on the root element and sidepanel.css maps it to --kh-text.
- Stop takes Send's place only while the agent works AND the box is empty (syncSendStop in sidepanel.ts), because a next message can still be queued with Send. Stop runs the existing /stop path (runChatCommandInPanel).
## Tried and ruled out
- Font files under mission/static/fonts/: the overlord serves them but a minion serves only the PAGES allowlist in aux-node/src/minion_pages.ts, so they would 404 on the minion page chat. Hence the data: URLs.
- Changing the fonts in ember.css :root: browser-ext/test/ember.test.ts requires those vars to equal canvas/static/theme/ember.css, so sidepanel.css overrides them in its own :root.
## Watch out
- chat.css is loaded by assist-panel.mjs after assist-panel.css and styles .assist-input-box and .assist-form > .assist-send; the composer rules in assist-panel.css carry an extra .assist-panel class to win.
- browser-ext/test/ember.test.ts (R67) and mission/static/assist-panel.test.mjs (R61) pinned Arial on .assist-panel; the new font needs those two assertions changed with it.
- NOT done: the page chat has no Steps chip, no Stop-in-place-of-Send and no text size setting (those need assist-panel.mjs). The Steps fold label does not count failures.
