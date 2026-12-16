---
title: "v1.3.0 chat look: fonts, bubbles, composer strip with Steps chip and Stop"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_b25161c5
cost: { minutes: 7, tokens: 85412 }
id: l-bc6869bd
scope: repo
status: active
replaces: l-b365a673
src: agent
touches:
  - aux/packages/mission/static/assist-panel.css
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/assist-panel.test.mjs
  - aux/packages/browser-ext/test/ember.test.ts
  - THIRD_PARTY_NOTICES.md
---

## Decided
- Space Grotesk and JetBrains Mono (latin woff2 from Google Fonts, hashes in THIRD_PARTY_NOTICES.md) are files in aux/packages/browser-ext/static/fonts/ (build.mjs copies static/ whole, so the zip needs no change) and data: URLs inside aux/packages/mission/static/assist-panel.css.
- Text size 12/13/14 is mountTextSize in browser-ext/src/sidepanel_text_size.ts: it sets data-text-size on the root element and sidepanel.css maps it to --kh-text.
- Stop takes Send's place only while the agent works AND the box is empty, because a next message can still be queued with Send. Side panel: syncSendStop in sidepanel.ts. Page chat (overlord and minion): updateSend in mission/static/assist-panel.mjs. Both run their existing /stop path.
- The Steps chip is the existing per-chat verbose setting; on the page chat updateSend relabels it on every draw, so /verbose and the steps page action stay in sync with it.
## Tried and ruled out
- Font files under mission/static/fonts/: the overlord serves them but a minion serves only the PAGES allowlist in aux-node/src/minion_pages.ts, so they would 404 on the minion page chat. Hence the data: URLs.
- Changing the fonts in ember.css :root: browser-ext/test/ember.test.ts requires those vars to equal canvas/static/theme/ember.css, so sidepanel.css overrides them in its own :root.
## Watch out
- chat.css is loaded by assist-panel.mjs after assist-panel.css and styles .assist-input-box and .assist-form > .assist-send; the composer rules in assist-panel.css carry an extra .assist-panel class to win.
- Stop also carries the class assist-send; it must stay after Send in the form, because querySelector('.assist-send') has to find Send.
- NOT done: the page chat has no text size setting. This card does not make the Steps fold label count failures. No live browser check against the mockups.
