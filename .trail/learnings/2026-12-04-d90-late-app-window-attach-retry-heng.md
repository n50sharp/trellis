---
title: D90 late app window attach retry and O9 unowned minion chat path
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_8fa7d31b
id: l-7258cd77
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/openapp/browser_app.test.ts
  - aux/packages/mission/src/openapp/browser_app.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
---

Decided: In openBrowserApp (aux/packages/mission/src/openapp/browser_app.ts), retry i.attach on E_NOT_FOUND every 400 ms up to APP_ATTACH_WAIT_MS (20 s, capped by totalMs) while keeping per-call waitMs <= AUTO_OPEN_TAB_WAIT_MS (15 s) so minion.test.ts stays inside the 30 s overlord timeout. Ruled out: raising per-call waitMs past 15 s (breaks R107 minion.test.ts assertion) or retrying on mismatch/other errors (D72 requires immediate return). Watch out for O9: wireUiMinion in aux/packages/aux-node/src/wire_ui_minion.ts already wraps fleet agent_turn with createFastRoute, but wireMinionPages and createMinionChat (POST /mission/api/assist for minion page and browser add-on chat) call w.turns().turn directly without fastRoute; fixing O9 requires adding wire_ui_minion.ts to owns.
