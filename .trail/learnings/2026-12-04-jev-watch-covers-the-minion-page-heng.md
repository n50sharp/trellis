---
title: JEV watch covers the minion page chat and the add-on chat
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_a038c5a8
cost: { minutes: 6, tokens: 107868 }
id: l-af3accb7
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_minion_o9.test.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/aux-node/src/fast_route.ts
---

Decided: minionFastRoute (wire_ui_minion.ts) is now the one place that builds the createFastRoute watch; wireUiMinion (fleet agent_turn) and wireMinionPages (page chat + add-on POST /mission/api/assist, both end in createMinionChat.ask) share one route per aux state dir (sharedRoutes). createMinionChat takes fast.wrap and runs the owner turn through it; the router sees the owner's own words, the task-context note is added inside the wrapped run. Cause of O9 on effibit01: the page chat called turns().turn directly, so no fast_decision was ever written. Also needed: those direct turns carry no onEvent, so observeSessionEvents never saw run_skill events; chatObservers/chatOnEvent in wire_ui_minion.ts feed the same observers (wire_turns.ts is not ours to edit). Ruled out: wrapping the explore turns (exploreAsk) - same as wireUiMinion, which leaves explore unwatched. Watch out: createFastRoute stays silent when the router finds no candidate skill and the big model ran none (fast_route.ts record: no_candidates), so a machine with no learned skills still records nothing - that is by design, not a bug. A route made with the test-only fast override is never shared; the first caller's append/panes closures win for a shared route. Mode on would act through the page chat too (same wrap); the turn result then is the fast reply with stop_reason end.
