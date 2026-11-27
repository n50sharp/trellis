---
title: Rename product UI to Trellis beta
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_dcf29496
id: l-2bf4df3d
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/static/manifest.json
  - aux/packages/browser-ext/static/sidepanel.html
  - aux/packages/browser-ext/test/manifest.test.ts
  - aux/packages/browser-ext/test/sidepanel.test.ts
  - aux/packages/mission/src/web/routes.test.ts
  - aux/packages/mission/static/index.html
  - aux/packages/mission/static/join.html
  - aux/packages/mission/static/minion-operate.html
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/setup.html
---

Decided: renamed UI titles, h1 brand headers (keeping accent dot span), browser-dialog copy, manifest.json name/short_name/description/default_title, and sidepanel.html title to 'Trellis beta' across owned mission and browser-ext files. Ruled out: editing CSS files (outside owns) or touching mission-setup.html, canvas, package names, or JS identifiers. Watch out: .topbar-brand h1 in aux/packages/mission/static/{operate,minion-operate,mission,team,setup}.css lacks white-space: nowrap (and operate/minion-operate/mission use flex-wrap: wrap on .topbar-brand), so 'Trellis beta' can wrap onto two lines on narrow viewports until white-space: nowrap is added to .topbar-brand h1.
