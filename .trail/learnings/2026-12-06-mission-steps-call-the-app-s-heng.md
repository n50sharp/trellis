---
title: "Mission steps call the app's own commands; command watches need their own port method"
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_62b96dde
cost: { minutes: 29, tokens: 209583 }
id: l-d9907b5e
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/steps_commands.test.ts
  - aux/packages/mission/src/plan/command_step.ts
---

## Decided
- A plan step names a command as way_hint {skill:"command:<name>", inputs} (the shape the store already keeps). specsOf (runner/steps.ts) turns it into way_hint "direct" plus spec.command; plan/command_step.ts runs it; nodeStepPort (aux-node/src/wire_learn.ts) offers direct and watchCommand.
- Reads run without asking, a change asks first (learn/tool_way.ts runToolWay); a watch never calls a change.
- An id or callsign learned while exploring is never reused: it comes from the plan or from the earlier command's answer ("@id"), because the learned one is whatever aircraft was there that day.
- A place is sent by name first, then once by the planner's lat/lon/radius_km (the D108h lead: the app could not resolve a place name while numbers answered).
- A read command skill with answer fields counts as working for the planner even before a test run (wiring.skillCard).
- Command calls use a 90000 character answer limit: the default 12000 halves long lists, and a track is oldest first, so the newest position would be cut off.
## Tried and ruled out
- Giving nodeStepPort a watchRead: run.ts then reads EVERY watch step through it and ordinary watches lose the agent. So the port has watchCommand and no watchRead.
## Watch out
- Watches are live: run.ts #runWatch reads a step that has a command through port.watchCommand (nodeRead, wired by the orchestrator on this branch), else port.watchRead; runner/steps_commands.test.ts runs all 3 tests (no todo).
- A node's direct now exists, so an old plan with a bare "direct" hint lists "the app's direct way" as tried; the planner prompt no longer offers it.
- Reuse: Hermes tools/arg_coercion.py _coerce_number/_coerce_boolean -> command_step.ts coerce (text kept when it does not parse); Kheira tool_way.ts runToolWay and rememberValues. pi packages: nothing fits (its coercion needs the tool's schema, a learned command keeps only argument examples).
