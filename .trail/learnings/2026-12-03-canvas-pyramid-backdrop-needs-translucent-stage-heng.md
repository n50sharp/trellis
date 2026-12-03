---
title: Canvas pyramid backdrop needs translucent stage and chrome
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_c571df50
id: l-42bc51fe
scope: repo
status: active
src: agent
touches:
  - aux/packages/canvas/static/app.css
  - aux/packages/mission/static/img/startup.jpg
  - aux/packages/canvas/static/theme/assets/startup.jpg
  - aux/packages/canvas/static/theme/ember.css
---

Decided: copied aux/packages/mission/static/img/startup.jpg to aux/packages/canvas/static/theme/assets/startup.jpg so @trellis/canvas serves it standalone, updated body::before in aux/packages/canvas/static/theme/ember.css to use assets/startup.jpg with overlay alphas <= 0.36, and made .canvas-stage, .topbar, .canvas-meta-bar, and .side-panel translucent in aux/packages/canvas/static/app.css with a radial scrim/text-shadow on .canvas-empty. Ruled out: only changing ember.css, because app.css loads after ember.css and painted opaque #06080c over .canvas-stage and #131a23 over .side-panel/.topbar, hiding ~80% of the pyramid. Watch out: test ember.css overlay alphas <= 0.45 in ember.test.mjs and verify screenshots at 1440x900 and 1280x720.
