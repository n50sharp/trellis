---
title: K1a probe confirms pane_act hits LoopGuard at call 3
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_73423458
id: l-bdbd8755
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/registry.ts
  - aux/packages/tools/src/guard.ts
---

decided: Added aux/packages/tools/src/guard_k1a_probe.test.ts with a stub PaneToolHost through Registry.runTool (aux/packages/tools/src/registry.ts) and LoopGuard (aux/packages/tools/src/guard.ts), plus a { todo: 'K1b' } test for the wanted K1b behaviour. Confirmed A1=yes (refused at call 3) and A2 ('E_CAP_REACHED pane_act called 3 times in a row with identical arguments; call refused. Change the arguments or try another approach.'). ruled out: Editing guard.ts or registry.ts (deferred to K1b); reusing Hermes agent/tool_guardrails.py (ToolCallGuardrailController, _drives_live_ui) or pi packages directly here because this is a probe of Kheira's existing Registry.runTool path (K1b will port tool_guardrails.py). watch out: Registry.runTool calls state.guard.check(name, args) before spec.run, so args-only LoopGuard refuses repeated pane_act scrolls even when snapshots change.
