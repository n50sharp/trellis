---
title: Operation header Menu placement and wrap
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_d006c4d9
id: l-fd06b7d5
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.css
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/operate.test.mjs
---

Moved #menu-wrap (#menu-toggle-btn labeled '☰ Menu') into a .topbar-head first row in aux/packages/mission/static/operate.html so it sits at top-right of the header card on all viewports. Added flex-wrap on .topbar, .topbar-head, .topbar-brand, .topbar-controls, and .stage-slot .stage-bar in aux/packages/mission/static/operate.css (stage-bar.css lacked flex-wrap, which previously pushed header controls past 390px), and bounded .operate-menu with max-width: calc(100vw - 16px). Renamed #menu-reset-btn to 'Start setup again (reset)...' while preserving the reset dialog and POST /mission/api/flow/reset API.
