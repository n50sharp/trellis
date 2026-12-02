---
title: R104a visible Trellis to Kheira rename
author: Heng
date: 2026-12-02
branch: sf/trellis-harness/t_b3ec518d
id: l-bf6f140d
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/scripts/build.mjs
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/browser-ext/static/manifest.json
  - aux/packages/browser-ext/static/sidepanel.html
  - aux/packages/browser-ext/test/build.test.ts
  - aux/packages/browser-ext/test/manifest.test.ts
  - aux/packages/browser-ext/test/sidepanel.test.ts
  - aux/packages/canvas/static/index.html
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/index.html
---

Decided: renamed all visible Trellis text to Kheira across aux/packages/mission/static/*.html/*.mjs (including version-label.mjs insertVersionInBrand regex, startup.mjs mountStartup, restart.mjs, loading.mjs, team.mjs, welcome.mjs, assist-panel.mjs), aux/packages/canvas/static/index.html, and aux/packages/browser-ext (manifest.json, sidepanel.html, src/sidepanel.ts, scripts/build.mjs). Ruled out: changing any inside names (trellis-* CSS classes, trellis.* storage keys, Trellis-Login header, trellisd binary, /get/trellis-browser-ext.zip route, __trellisLearnRec). Watch out: tests outside static/ also assert visible page text: aux/packages/mission/src/web/routes.test.ts:159 now asserts /Kheira beta Mission/ against static/index.html (updated in this card by the orchestrator after the first gate run). The R104a static tests live in static/kheira-brand.test.mjs and run through the bridge src/ui/kheira-brand.static.test.ts (the package test glob only runs src/**/*.test.ts).
