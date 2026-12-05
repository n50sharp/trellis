---
title: "R113a: retired mission and setup pages removed; mountChat kept for sidepanel"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_fb952091
id: l-3a0d540a
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/index.test.ts
  - aux/packages/mission/src/web/routes.test.ts
  - aux/packages/mission/src/web/static-page.test.ts
  - aux/packages/mission/src/web/ui_pages.test.ts
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/mission/static/setup.test.mjs
  - aux/packages/mission/static/static-css.test.mjs
  - aux/packages/mission/static/version-label.test.mjs
  - core/e2e/e2e009/rig_test.go
---

Decided: deleted static/index.html, mission.mjs, mission.css, board.mjs, plan-steps.mjs, setup.html, setup.css, mission.test.mjs, the #chat auto-mount in chat.mjs, and the /mission/api/<id>/plan route in src/web/routes.ts; kept /mission/, /mission/index.html, /mission/static/index.html, and /mission/static/setup.html redirecting (302) to the current flow page (or operate.html when welcome is unset). Ruled out: deleting mountChat in chat.mjs and chat.css because static/sidepanel.mjs (Batch 2 item 3) and static/sidepanel.test.mjs (run via src/ops/tabs.static.test.ts) still import/test them. Watch out: kheira-accept tests committed HEAD, so test updates must be committed before running kheira-accept; also plan-steps.mjs was not used by mission-setup.mjs so mission.test.mjs was removed with it.
