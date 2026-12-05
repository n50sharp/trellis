---
title: "D106: Operation page 2-tab polling budget under 2 req/s"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_c23fe8cc
id: l-abd906d0
scope: repo
status: active
replaces: l-6bd654e8
src: agent
touches:
  - aux/packages/mission/static/operate-poll.test.mjs
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/terminal.mjs
  - aux/packages/mission/static/terminal.test.mjs
  - aux/packages/mission/static/canvas-view.mjs
---

Decided: slowed SHOT_EVERY_MS in aux/packages/mission/static/canvas-view.mjs from 1500 to 2000ms (still 1-2s while shown; cuts 2-tab frame polling from 1.33 to 1.00 req/s), slowed operate.mjs background pageFeed timers (canvasPollMs 12s, statePollMs 12s, minionListMs 20s, browserStatusMs 60s, assist idlePollMs 12s, learn pollMs 15s), slowed assist-panel.mjs agentsPollMs to 30s, context-meter.mjs intervalMs to 30s, and terminal.mjs callsPollMs to 30s. Stopped shotViews.second when el.canvasSecond is hidden (added canvasSecond to el in operate.mjs) and terminal.mjs expiryTimer/onVisibility when isElementHidden(container) is true (walking parentNode/parentElement for .hidden, since el in terminal.mjs is the DOM factory function). Ruled out: slowing active assist pollMs (kept 1500ms when working/waiting/pending/talkTo) or removing canvas frame polling. Watch out: operate.test.mjs had assertions on SHOT_EVERY_MS=1500 and idlePollMs:8000 that had to be updated; operate-poll.test.mjs verifies <2.0 req/s idle over 60s with 1 minion and 2 attached tabs and hidden canvasSecond.
