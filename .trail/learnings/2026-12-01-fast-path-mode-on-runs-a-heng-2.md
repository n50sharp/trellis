---
title: Fast path mode on runs a confident skill through run_skill; cap read from fast.json
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_7df146e6
cost: { minutes: 1, tokens: 1436 }
id: l-df54ce00
scope: repo
status: active
replaces: l-9796fe74
src: agent
touches:
  - aux/packages/aux-node/src/fast_route.ts
  - aux/packages/mission/src/fast/router.ts
  - aux/packages/mission/src/fast/api.ts
  - aux/packages/mission/src/fast/api.test.ts
  - aux/packages/aux-node/src/fast_act.test.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
---

Decided: in aux-node/src/fast_route.ts createFastRoute.wrap, mode on with act deps awaits the router (routeDetailed) before the turn, and for a kind=skill pick with all slots filled and an open pane it calls the run_skill tool with the turn's agent id so trust mode and approvals apply unchanged; the reply is a template line, a failed step hands one line to the big model, 'redo' reruns on the big model and records a miss, 2 misses switch that skill off (fast-shadow.json), mission/src/fast/api.ts refuses mode on below 95% over 50 cases for the current jev model. The settings routes (GET/POST /mission/api/fast/settings) are mounted in wire_ui_overlord.ts; POST needs a trellis-login header and writes one config_change row. Fix in rework: the daily cap the owner sets is stored in fast.json, but wire_ui_overlord.ts and wire_ui_minion.ts used to hand createFastDecider a hardcoded daily_cap_usd 0.5, so the new cap showed in GET but was never enforced. Both now read it from the same createFastSettingsReader (fastCap() / cap()). Watch out: the reader caches 5 s and the settings route drops fastReader after a write; the decider calls settings() on every decision so a new cap applies at the next call. Tests in fast_act.test.ts guard against the hardcode returning. The flaky D52 headless Chrome test failed once in an accept run and passed on rerun.
