---
title: Overlord chat turn carries stop_reason and live ownerTurns reports
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_5410c55e
id: l-b4ff323b
scope: repo
status: active
replaces: l-836171f9
src: agent
touches:
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/aux-node/src/main.ts
  - aux/packages/aux-node/src/wire_services.ts
  - aux/packages/aux-node/src/missions.ts
---

Decided: AssistRunTurn (aux/packages/mission/src/assist/assist.ts) returns AssistTurnResult ({text, stop_reason?, reports?}), normalizeTurnResult keeps string-returning test callers working at runtime, and AssistAnswer carries stop_reason and reports (reusing ChatTurnReport from chat/chat_turn.ts). wireUiOverlord (aux/packages/aux-node/src/wire_ui_overlord.ts) wraps non-~btw helper turns in deps.ownerTurns?.begin(opts.profile || ASSIST_PROFILE) and returns {text, stop_reason, reports}. main.ts forwards agentControl.ownerTurns alongside chatApprovals through startServices (aux/packages/aux-node/src/wire_services.ts) and startMissions (aux/packages/aux-node/src/missions.ts) into wireUiOverlord. Ruled out: changing reply wording or adding 'What I did:' in assist.ts (reserved for cc6). Watch out: ~btw sessions skip ownerTurns.begin so side questions never bypass trust-mode approval gates.
