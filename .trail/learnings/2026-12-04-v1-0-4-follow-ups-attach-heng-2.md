---
title: "v1.0.4 follow-ups: attach limit, explore watch, add-on tabs, flaky pane tests (15-min add-on cap)"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_257a6a09
cost: { minutes: 1, tokens: 4468 }
id: l-6fe7ff50
scope: repo
status: active
replaces: l-1d71d358
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_minion_sidepanel.test.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/aux-node/src/wire_ui_overlord_turns.test.ts
  - aux/packages/browser-ext/static/sidepanel.html
  - aux/packages/browser-ext/test/r84.test.ts
  - aux/packages/pane/src/driver/navigate_hash.test.ts
  - aux/packages/pane/src/controller/controller.test.ts
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/aux-node/src/panes_d85.test.ts
  - aux/packages/tools/src/pane.test.ts
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/browser-ext/src/sidepanel_api.ts
---

Decided: (1) openBrowserApp (mission/openapp/browser_app.ts) gives each attach attempt only the time left (no 2 s floor, no full wait when 0 is left) and cuts a hanging attach off at that time + 250 ms with withinMs; no attempt starts after the limit. (2) createMinionChat (aux-node/wire_ui_minion.ts) ownerTurn now takes the session id, and exploreAsk's turn callback uses it, so every explore turn passes the JEV fast.wrap watch (one fast_decision per turn, answer unchanged). (3) panes.ts createAddonLink wraps every pane controller (withTabs): when the add-on link is down it keeps listing the tabs last seen (link=reconnecting, 90 s) or one placeholder row x-addon-reconnecting for a paired add-on; snapshot/act on it throw E_UNAVAILABLE 'reconnecting'. tools/pane.ts pane_list prints the reconnecting note. D85 cause: browserext/service.ts endSession drops all tabs on a link drop and after a node restart nothing is attached until the add-on re-attaches, so pane_list was empty and the agent said gone. (4) Flaky pane tests: controller.test.ts 'a silent human lease goes to paused' used real 250/250/600 ms sleeps around a 400 ms lease timer (now node:test mock timers); driver/navigate_hash.test.ts asserted Date.now()-t0 >= 25 against a 30 ms timer and saw 22 ms (now asserts the load event fired). (5) wire_ui_overlord.ts createChatAgentTurns: two createAgentTurnRemote, 20 min ordinary, EXPLORE_MAX_MS+5 min for explore prompts (same matchExplore test as the minion, never for work: sessions). (6) sidepanel.html says 15 min cap. Ruled out: changing agent_chat_route.ts for a per-call timeout (not owned); a shared sleep helper file for pane tests. Watch out: the placeholder row only shows for agents with no mission and only within 90 s of the last connected/seen tab or node start; sidepanel.ts stop message and WATCH_LEARN_CAP_MS (sidepanel_api.ts) now say 15 min too (orchestrator commit 68e6de52); the node sends cap_ms, the constant is only the fallback; r84.test.ts line 25 was changed to match the label; other pane tests still use real sleeps longer than their window (safe under load).
