---
title: "R200 F4 session.warm across loop, aux-node, wire_turns, and assist"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_4e0f71d4
id: l-2757e3dd
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/api_session_warm_r200.test.ts
  - aux/packages/agent-runtime/src/loop.ts
  - schema/v1/aux-api.json
---

Decided: AgentRuntime.warmSession (aux/packages/agent-runtime/src/loop.ts) handles bus method session.warm via getOrCreateSession, with pendingSessions deduplicating concurrent warm+turn rebuilds and TurnTiming.sessionMs reporting rebuild ms in assist timing. aux-node/src/api.ts handles session.warm (listed in schema/v1/aux-api.json under methods and bus), starts the agent if stopped, and forwards session.warm to the agent bus. assist.ts triggers triggerWarm(runtimeSession(sid)) in the background inside history() and newChatInfo() (and marks warmed in ask()), guarded by warmedSessions so each runtime session warms at most once and failures only log. wire_turns.ts overlordRunTurn registers the warm host via registerWarmSession (same pattern as browserext/service.ts registerBrowserStatusSupplier) and captures createAuxTurns's warmer via lastListWarmer inside listAgents() so wire_services.ts's lazy wrapper (which only forwards turn/cancel/listAgents/steer/btw) still reaches session.warm without editing unowned wire_services.ts or wire_ui_overlord.ts. Ruled out: editing unowned wire_services.ts, wire_ui_overlord.ts, wire_ui_minion.ts, or static page files; retrying failed warms on every 1.5s GET poll. Watch out: schema/v1/aux-api.json puts agent-bus methods under top-level key 'bus' (not 'agent_bus'); rolled sessions use sid~rN so assist.ts must warm runtimeSession(sid), not raw sid.
