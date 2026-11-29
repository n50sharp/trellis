---
title: R67a ember tokens supersede Ember Dusk palette
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_c83925f1
id: l-778e02d7
scope: repo
status: active
replaces: l-b43fd5c5
src: agent
touches:
  - aux/packages/canvas/static/theme/ember.css
  - aux/packages/browser-ext/static/ember.css
  - aux/packages/mission/src/web/routes.test.ts
  - aux/packages/browser-ext/static/sidepanel.css
  - aux/packages/mission/static/static-css.test.mjs
  - aux/packages/mission/src/web/static-page.test.ts
---

Updated aux/packages/canvas/static/theme/ember.css and aux/packages/browser-ext/static/ember.css to R67 tokens (--card #2b1b12, --text #f6e4cf, --accent #f6bc62), replacing the Ember Dusk #5a463b/#fff1e2/#f2b45e values from l-b43fd5c5. Still true from l-b43fd5c5: --bg:#4a382f kept for aux/packages/mission/src/web/routes.test.ts, url('assets/bg-shapes-final.webp') in canvas, and var(--card-glass)/var(--bg-2)/var(--card-2) swaps in mode.css (.mode-strip), mission-setup.css (.more-details), terminal.css (.term-output), and stop.css (.stop-banner, .stop-banner-error). R67 sets the shared .btn default border-radius to var(--rad-sm) (9px) in ember.css, while per-page .btn overrides and .sp-btn (40px md, 32px sm in aux/packages/browser-ext/static/sidepanel.css) keep 8px for operate.test.mjs R39. Wired aux/packages/mission/static/static-css.test.mjs into aux/packages/mission/src/web/static-page.test.ts so node --test runs it.
