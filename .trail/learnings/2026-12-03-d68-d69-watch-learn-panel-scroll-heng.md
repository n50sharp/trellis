---
title: "D68 D69: Watch/Learn panel scroll and mutual exclusion with Open app"
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_a1a24b44
id: l-ecf5ca6b
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/learn.css
  - aux/packages/mission/static/learn.mjs
  - aux/packages/mission/static/minion-operate.css
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/open-app.mjs
  - aux/packages/mission/static/operate.css
  - aux/packages/mission/static/operate.mjs
---

D68: .learn-panel in learn.css failed to scroll and overflowed 1280x720 windows because (1) .canvas-panel in minion-operate.css and operate.css had overflow:hidden and z-index:1, and the D58 :has(.open-app-form:not([hidden])) lift rule did not include .learn-panel:not([hidden]), so .canvas-panel clipped .learn-panel; (2) learn.css max-height min(620px, 78vh) exceeded the remaining viewport height below .canvas-bar at 720p. Fixed by adding .canvas-panel:has(.learn-panel:not([hidden])) to both CSS files, updating learn.css max-height, and adding fitPanel() in learn.mjs (mountLearn) using win.innerHeight and panel.getBoundingClientRect().top on render and window resize. D69: Wired onOpen callbacks in open-app.mjs (open) and learn.mjs (toggle click + start), plus closePanel() in learn.mjs (which sets st.open=false and re-renders without stopping st.rec/st.apiRec or timers), and connected them in minion-operate.mjs and operate.mjs so the last-clicked panel wins while any active Watch/Learn recording keeps running.
