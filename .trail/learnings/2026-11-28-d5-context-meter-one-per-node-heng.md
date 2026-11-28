---
title: "D5 context meter: one per node, fed from context_usage bus events"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_b9f80752
cost: { minutes: 9, tokens: 144912 }
id: l-e8a9133b
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/ctx_budget.test.ts
  - aux/packages/mission/src/web/context_meter.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
---

Decided: ONE meter per node (mission/src/web/context_meter.ts nodeContextMeter singleton; a node is one process). api.ts dispatchBusEvent feeds it from the runtime's context_usage event (loop.ts emitContextUsage: before AND after each model call, mission_id added when the turn has a mission). Keys: mission_id, session_id, agent:<name>, else the node's latest report, else the default fetched with the new bus method context.usage (default model, used 0) so the line shows budget/window before the first call. routes.ts no longer answers 503 (falls back to nodeContextMeter) and no longer 400s without ?mission. minionui/ui.ts got GET /mission/api/context. Ruled out: editing minion_pages.ts PAGES whitelist (not owned) - ui.handle serves /mission/static/context-meter.mjs instead; a per-session meter map (Agent Chat sessions are not missions: assist uses a fake mission id). Watch out: meter.usage is async now; the release check must prove on ryzen (Windows) and the Linux minion that the line shows 'Context used X of Y (window Z)' after a real chat turn.
