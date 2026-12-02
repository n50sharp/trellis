---
title: R104a visible Trellis to Kheira rename
author: Heng
date: 2026-12-02
branch: sf/trellis-harness/t_b3ec518d
id: l-e7f64a9d
scope: repo
status: active
replaces: l-bf6f140d
src: agent
touches:
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/canvas/static/index.html
  - aux/packages/mission/src/web/routes.test.ts
---

Decided: renamed all visible Trellis text to Kheira across aux/packages/mission/static/*.html/*.mjs (including version-label.mjs insertVersionInBrand regex, startup.mjs mountStartup, restart.mjs, loading.mjs, team.mjs, welcome.mjs, assist-panel.mjs), aux/packages/canvas/static/index.html, and aux/packages/browser-ext (manifest.json, sidepanel.html, src/sidepanel.ts, scripts/build.mjs), updated aux/packages/mission/src/web/routes.test.ts to assert /Kheira beta Mission/ against static/index.html, and added aux/packages/mission/src/ui/kheira-brand.static.test.ts bridging static/kheira-brand.test.mjs. Ruled out: changing any inside names (trellis-* CSS classes, trellis.* storage keys, Trellis-Login header, trellisd binary, /get/trellis-browser-ext.zip route, __trellisLearnRec). Watch out: @trellis/mission runs only src/**/*.test.ts, so new static/*.test.mjs files require a one-line src/ui/<name>.static.test.ts bridge; version-label.mjs insertVersionInBrand matches /^Kheira\b/ and must stay in sync with HTML brand text.
