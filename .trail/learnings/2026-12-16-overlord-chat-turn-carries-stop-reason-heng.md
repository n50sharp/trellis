---
title: Overlord chat turn carries stop_reason and ownerTurns reports
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_5410c55e
id: l-836171f9
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/assist.ts
---

Decided: AssistRunTurn (aux/packages/mission/src/assist/assist.ts) returns AssistTurnResult ({text, stop_reason?, reports?}) and normalizeTurnResult keeps unowned string-returning test callers working at runtime while AssistAnswer carries stop_reason and reports (reusing ChatTurnReport from chat/chat_turn.ts). wire_ui_overlord.ts adds UiOverlordDeps.ownerTurns (Pick<OwnerTurns, 'begin'>) and wraps non-~btw helper turns in deps.ownerTurns?.begin(opts.profile || ASSIST_PROFILE), returning {text, stop_reason, reports} to createAssist. Ruled out: changing reply wording or adding 'What I did:' in assist.ts (reserved for cc6) and editing unowned files. NOT DONE / watch out: main.ts (line 209), wire_services.ts (lines 302, 560), and missions.ts (lines 141, 882) are outside owns: and currently forward only chatApprovals, not agentControl.ownerTurns, so deps.ownerTurns is undefined on a live node until those three files wire it.
