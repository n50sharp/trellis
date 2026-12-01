---
title: "D50/D51 shared page live-feed, minion whitelist, and reload guard"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_69bf16d1
id: l-ca855493
scope: repo
status: active
replaces: l-de87a11a
src: agent
touches:
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/learn.mjs
  - aux/packages/mission/static/minion-operate.test.mjs
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/mission/static/restart.mjs
  - aux/packages/mission/static/restart.test.mjs
---

Decided: Added static/live-feed.mjs (createLiveFeed, getPageFeed keyed by doc WeakMap) for operate.mjs and tabs-machines.mjs, and passed feed into mountAssist and mountLearn from operate.mjs so all overlord Operation panels share one timer and deduplicate requests by URL/key. Ruled out: importing live-feed.mjs from assist-panel.mjs, learn.mjs, or minion-operate.mjs because aux-node/src/minion_pages.ts whitelists static files and does not serve live-feed.mjs (a transitive static import would 404 and break Agent Chat and Watch me on the minion Operation page); instead assist-panel.mjs and learn.mjs accept opts.feed/ctx.feed and fall back to local visibilitychange + in-flight guarded timers when unprovided. Watch out: live-feed.mjs tracks lastRunAt rather than freezing nextDueAt=Infinity when getIntervalMs() returns 0; also createRestartController in restart.mjs plus operate.mjs and minion-operate.mjs guard onReconnected/location.reload() with reconnectedOnce/reloadedOnce so sequential or flapping reconnects reload at most once.
