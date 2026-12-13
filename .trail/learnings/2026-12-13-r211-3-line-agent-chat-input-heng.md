---
title: R211 3-line agent chat input
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_09e942e5
id: l-4b15eff3
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/static/sidepanel.css
  - aux/packages/browser-ext/static/sidepanel.html
  - aux/packages/mission/static/assist-panel.css
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/chat.css
---

Decided: set rows=3 and 3-line calc(1.4em * 3 + ...) min-height on .assist-input and .assist-input-box across assist-panel.mjs, assist-panel.css, chat.css, sidepanel.html, and sidepanel.css. Ruled out: changing max-height or resizeInput() auto-grow behavior. Watch out: chat.css overrides .assist-input-box and .assist-input-box > .assist-input min-height separately from assist-panel.css, so both must be updated.
