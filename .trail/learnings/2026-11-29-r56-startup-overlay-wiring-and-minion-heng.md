---
title: R56 startup overlay wiring and minion_pages allowlist
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_8e265f1d
id: l-9561c384
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/minion_pages.test.ts
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/mission/src/web/static-page.test.ts
  - aux/packages/mission/static/index.html
  - aux/packages/mission/static/join.html
  - aux/packages/mission/static/minion-operate.html
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/welcome.html
---

minion_pages.ts serves static files from an explicit PAGES allowlist and MIME map (not recursive dir serving like routes.ts), so new assets (startup.mjs, startup.css, img/startup.jpg) and .jpg/.jpeg MIME types must be added to minion_pages.ts. In aux/packages/mission, package.json tests only run src/**/*.test.ts, so static/*.test.mjs must be imported from src/web/static-page.test.ts. startup.mjs observes /mission/api/ fetches (excluding version, machines, team) and trellis:ready to detect first data without modifying page modules.
