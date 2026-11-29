---
title: Older Ember Dusk copy superseded by R67a tokens
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_c83925f1
id: l-13f10a4f
scope: repo
status: active
replaces: l-a97f1a10
src: agent
touches:
  - aux/packages/canvas/static/theme/ember.css
  - aux/packages/browser-ext/static/ember.css
  - aux/packages/mission/src/web/routes.test.ts
---

The 2026-11-27 Ember Dusk lesson (l-a97f1a10, duplicate of l-b43fd5c5) is no longer true for colours: aux/packages/canvas/static/theme/ember.css and aux/packages/browser-ext/static/ember.css now use the R67a tokens (--card #2b1b12, --text #f6e4cf, --accent #f6bc62). Still true: --bg #4a382f kept for aux/packages/mission/src/web/routes.test.ts.
