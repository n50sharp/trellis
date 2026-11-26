---
title: Operation header menu stacking above canvas grid
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_9199c9d5
id: l-710097f8
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.css
  - aux/packages/mission/static/operate.test.mjs
---

ember.css sets body > * { position: relative; z-index: 1 }, which traps <header class=topbar> in a z-index:1 stacking context behind the later <main class=operate-shell> sibling even though #operate-menu had z-index:50. Giving .topbar position:relative; z-index:30; overflow:visible in aux/packages/mission/static/operate.css lifts the header and #operate-menu (z-index:50) above .operate-shell and .canvas-panel (z-index:1) and .canvas-view iframe (z-index:0), while .ops-drawer (z-index:40) and .dialog-backdrop (z-index:60) layer above them. Watch out for ember.css body > * creating peer stacking contexts on any header with dropdowns.
