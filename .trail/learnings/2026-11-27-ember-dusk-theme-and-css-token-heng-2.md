---
title: Ember Dusk theme and CSS token cleanup
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_882c8541
id: l-b43fd5c5
scope: repo
status: active
replaces: l-a97f1a10
src: agent
touches:
  - aux/packages/browser-ext/static/ember.css
  - aux/packages/canvas/static/theme/ember.css
  - aux/packages/mission/static/mission-setup.css
  - aux/packages/mission/static/mode.css
  - aux/packages/mission/static/stop.css
  - aux/packages/mission/static/terminal.css
  - aux/packages/mission/src/web/routes.test.ts
---

Updated aux/packages/canvas/static/theme/ember.css and aux/packages/browser-ext/static/ember.css to Ember Dusk (#4a382f bg, #5a463b card, #fff1e2 text, #f2b45e accent), keeping url('assets/bg-shapes-final.webp') in canvas instead of the preview's relative ../../theme/assets/ path. Replaced near-black hardcoded backgrounds in aux/packages/mission/static/mode.css (.mode-strip), mission-setup.css (.more-details), terminal.css (.term-output), and stop.css (.stop-banner, .stop-banner-error) with var(--card-glass)/transparent, var(--bg-2), and var(--card-2) so they do not render as dark boxes on the lighter background. Updated aux/packages/mission/src/web/routes.test.ts to assert /--bg:#4a382f/. Added WCAG >= 4.5:1 contrast check in aux/packages/canvas/static/theme/ember.test.mjs and variable-sync check in aux/packages/browser-ext/test/ember.test.ts.
