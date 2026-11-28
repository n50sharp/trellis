---
title: R43 operate card maximize/minimize
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_110897a8
id: l-bdbfce93
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.css
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/mission/static/terminal.css
  - aux/packages/mission/static/terminal.mjs
---

Added mountCardSize in aux/packages/mission/static/card-size.mjs wired into operate.mjs, operate.html, operate.css, and terminal.mjs (via opts.headerActions). Layout state is kept per-screen in memory and applied via CSS classes (.is-maximized, .is-minimized, .has-maximized, .has-minimized, .has-strip, .single-visible) inside .operate-left so iframes are never moved or reloaded and #assist-panel (Agent Chat) stays fixed. FakeElement in tests stores attributes via setAttribute/getAttribute rather than .title property, so card-size.mjs sets both.
