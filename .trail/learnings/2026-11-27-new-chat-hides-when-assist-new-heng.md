---
title: New chat hides when /assist/new returns 404
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_9ca17e04
id: l-93b9bce3
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/browser-ext/src/sidepanel_api.ts
  - aux/packages/browser-ext/test/sidepanel.test.ts
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/assist-panel.test.mjs
---

On minion nodes, minionui/ui.ts has no /mission/api/assist/new route and answers 404 (and wire_ui_minion.ts uses a single minion-page session). Both aux/packages/mission/static/assist-panel.mjs (newChat) and aux/packages/browser-ext/src/sidepanel.ts + sidepanel_api.ts (startNewAssistChat) now hide and disable the New chat button and preserve existing messages when POST /mission/api/assist/new returns 404 or 405, instead of clearing the local view.
