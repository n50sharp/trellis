---
title: "R76 skill router shadow: watch-only wrap, tool events via session observers"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_78a7b098
cost: { minutes: 16, tokens: 239907 }
id: l-c33ae6c5
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/fast_route.test.ts
  - aux/packages/aux-node/src/fast_route.ts
  - aux/packages/aux-node/src/wire_turns.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/mission/src/fast/router.test.ts
  - aux/packages/mission/src/fast/router.ts
  - aux/packages/agent-runtime/src/fast.ts
  - aux/packages/aux-node/src/agent_chat_route.ts
  - aux/packages/aux-node/src/minion_chat.ts
---

Decided: the fast skill router (mission/src/fast/router.ts, pure) only GUESSES; aux-node/src/fast_route.ts wrap() runs it next to the Agent Chat turn (overlord self path in wire_ui_overlord.ts machineTurn.local, minion agent_turn in wire_ui_minion.ts runTurn) and never calls run_skill or any tool. After the turn it compares the pick with the big model's own run_skill / app_op tool events and records fast_decision use route outcome shadow agree, plus fast-shadow.json (cases/agrees per skill, reset when the jev model version changes; exact-name picks kept in a separate 'exact' bucket since they use no JEV). Tool events reach the wrapper through observeSessionEvents in wire_turns.ts (a per-session observer registry fed by overlordRunTurn and minionAgentsPort), because chatTurn in fleet.ts returns only text and fleet.ts is not ours to change; onEvent is only added to the turn options when someone observes, so the turn's options are otherwise unchanged. Ruled out: changing the turn runner or its signature; counting timeouts/errors/sensitive as router decisions (they are line problems, not disagreement) and counting 'no candidates' when the big model also ran no skill (would flood the ledger and inflate agreement). Watch out: the card named skills/src/risk.ts for 'SOP-irreversible labels' but that file is the change-risk ladder; the real rule is pane/src/driver/safety.ts classifyAction (pay/delete/send/accept_terms/submit_unknown_form), used by irreversibleLabel() on each click/select step name. mode 'on' behaves like shadow until card jevact. The minion side reads state dir from resolveAuxStateDir() and the core socket from TRELLIS_CORE_SOCKET because fleet.ts does not pass them; a missing fast.json means off. The overlord now shares one fast.json reader and one JEV decider between watch jobs and the route shadow (same daily cap file). The router needs the JEV decider's mode to be shadow/on or it answers fallback 'off'. Full aux-node suite had one unrelated flaky failure (main_wiring D32 test, temp dir race) that passed on rerun.
