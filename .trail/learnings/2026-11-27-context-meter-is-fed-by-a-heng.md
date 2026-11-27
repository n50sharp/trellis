---
title: Context meter is fed by a context_usage bus event into createContextMeter
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_f786764d
cost: { minutes: 1, tokens: 1605 }
id: l-74cad286
scope: repo
status: active
src: agent
---

Decided: loop.ts emits a context_usage bus event at each turn_start (contextUsage: used/budget/window/model); routes.ts exports createContextMeter() (record/usage) as the port behind GET /mission/api/context. Ruled out: binding service.contextMeter inside the mission package - the consumer of agent bus events lives in aux-node (api.ts, wire_services, wire_ui_overlord). Watch out: whoever wires it must map session_id to mission_id, call meter.record on each context_usage event and bind service.contextMeter; without a bound port the route answers 503 and context-meter.mjs hides the line.
