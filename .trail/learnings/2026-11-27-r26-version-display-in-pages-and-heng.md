---
title: R26 version display in pages and browser extension
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_965c43dc
id: l-8b981c98
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/minion_pages.test.ts
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/browser-ext/scripts/build.mjs
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/browser-ext/test/build.test.ts
  - aux/packages/browser-ext/test/sidepanel.test.ts
  - aux/packages/canvas/static/index.html
  - aux/packages/mission/src/web/routes.ts
  - aux/packages/mission/static/index.html
  - aux/packages/mission/static/join.html
---

Added GET /mission/api/version via resolveReleaseVersion (aux/packages/mission/src/web/version.ts) checking core.hello (aux_version then core_version), <releaseRoot>/aux/state.json, and aux bundle manifest.json. Wired it in mission/src/web/routes.ts and aux-node/src/minion_pages.ts (which also exposes version-label.mjs in PAGES). Created shared mission/static/version-label.mjs to insert v<version> into <title> and brand <h1> on all 8 mission HTML pages and canvas/static/index.html without breaking plain titles on failure or touching unrelated headings. Updated browser-ext/scripts/build.mjs (--version) and scripts/release.sh to stamp Chrome-dotted manifest.version and action.default_title, and browser-ext/src/sidepanel.ts to read chrome.runtime.getManifest().version into title and .sp-title.
