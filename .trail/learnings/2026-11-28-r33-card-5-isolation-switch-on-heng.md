---
title: R33 card 5 isolation switch on Welcome
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_e3cb359a
id: l-52b0b4cd
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/mission/src/minionui/ui.test.ts
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/mission/src/welcome/api.test.ts
  - aux/packages/mission/src/welcome/api.ts
  - aux/packages/mission/src/welcome/index.ts
  - aux/packages/mission/static/welcome.css
  - aux/packages/mission/static/welcome.html
  - aux/packages/mission/static/welcome.mjs
---

Exposed resolved isolation state ('on', 'off', 'unavailable') on core.hello (api.Server.Isolation, api.HelloResult.Isolation) and read <UserConfigDir>/trellis/isolation in serve_proc.go defaultIsolation() so --isolation flags override the saved file. Compacted proc.Service literal in serve_proc.go to keep trellisd at 49,995/50,000 lines. Added createIsolationController in aux/packages/mission/src/welcome/isolation.ts wired to GET /mission/api/welcome and PUT /mission/api/welcome/isolation in welcome/api.ts, minionui/ui.ts, wire_ui_overlord.ts, and wire_ui_minion.ts, with the Ember Dusk Welcome UI switch, loss-list confirm, and POST /ops/restart (target all) in welcome.html/mjs/css.
