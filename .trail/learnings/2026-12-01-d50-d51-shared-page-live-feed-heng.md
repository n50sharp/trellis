---
title: "D50/D51 shared page live-feed, hidden tab pause, slow note, and reload guard"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_69bf16d1
id: l-de87a11a
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/learn.mjs
  - aux/packages/mission/static/loading.mjs
  - aux/packages/mission/static/loading.test.mjs
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/minion-operate.test.mjs
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/mission/static/restart.test.mjs
  - aux/packages/mission/static/tabs-machines.mjs
---

Decided: Added static/live-feed.mjs (createLiveFeed, getPageFeed keyed by doc WeakMap) so operate.mjs, tabs-machines.mjs, learn.mjs, and assist-panel.mjs share one timer and deduplicate requests by URL/key (cutting idle 16s requests from 36+ to <=20). Added setSlowNote in loading.mjs ('Connecting... Trellis is slow to answer') and exponential backoff + in-flight guard in live-feed.mjs. Ruled out: adding static import of live-feed.mjs in minion-operate.mjs because minion_pages.ts whitelists static files and is not owned; instead minion-operate.mjs uses a local in-flight + visibilitychange guard and passes idlePollMs: 8000 to assist-panel.mjs. Watch out: live-feed.mjs tracks lastRunAt rather than freezing nextDueAt=Infinity when a dynamic getIntervalMs() returns 0, otherwise assist-panel polling never resumes when waiting becomes true; also operate.mjs/minion-operate.mjs guard onReconnected with reloadedOnce so location.reload() fires at most once per restart.
