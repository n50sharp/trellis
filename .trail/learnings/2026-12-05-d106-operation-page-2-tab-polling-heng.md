---
title: "D106: Operation page 2-tab polling budget under 2 req/s"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_c23fe8cc
id: l-6bd654e8
scope: repo
status: active
replaces: l-79cda199
src: agent
touches:
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/canvas-view.mjs
  - aux/packages/mission/static/context-meter.mjs
  - aux/packages/mission/static/operate-poll.test.mjs
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/mission/static/terminal.mjs
---

Decided: slowed SHOT_EVERY_MS in aux/packages/mission/static/canvas-view.mjs from 1500 to 2000ms (still 1-2s while shown; cuts 2-tab frame polling from 1.33 to 1.00 req/s), slowed operate.mjs background pageFeed timers (canvasPollMs 12s, statePollMs 12s, minionListMs 20s, browserStatusMs 60s, assist idlePollMs 12s, learn pollMs 15s), slowed assist-panel.mjs agentsPollMs to 30s, context-meter.mjs intervalMs to 30s, and terminal.mjs callsPollMs to 30s. Stopped shotViews.second when canvasSecond is hidden and terminal.mjs expiryTimer when el.hidden. Ruled out: slowing active assist pollMs (kept 1500ms when working/waiting/pending/talkTo) or removing canvas frame polling. Watch out: operate.test.mjs had assertions on SHOT_EVERY_MS=1500 and idlePollMs:8000 that had to be updated; operate-poll.test.mjs now verifies <2.0 req/s idle over 60s with 1 minion and 2 attached tabs.
