---
title: "cu0: computer use for native apps builds on the existing UIA helper; desktop acts are never classed sensitive today"
author: ChiefEngineer
date: 2026-12-20
branch: main
cost: { minutes: 75 }
id: l-cu0d1214
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/driver.ts
  - aux/packages/pane/src/desktop/node.ts
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
  - aux/packages/tools/src/registry.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/mission/src/welcome/welcome.ts
---

decided: v1.4.0 computer use extends the R75-8 UIA helper (owner-session PowerShell started by a one-off /IT task for TRELLIS_UIA_USER, loopback + one-use token) instead of adopting DSH cua-mcp or Cua Driver. DSH cua-mcp exposes one `cua_run_code` program per call and its `cua/operation-prepare` listeners cannot refuse an act, so a per-act sensitive ask cannot sit inside it.
hole: aux/packages/pane/src/desktop/driver.ts L246 (and L153 for learned ops) sets irreversible:false, irreversible_class:"none" on EVERY desktop act, so a UIA invoke on a control named Delete/Send skips the sf1 always-ask in Operator/Supervisor. Fix = run the node's ControlType+Name+AutomationId through pane/src/driver/safety.ts classifyAction + isSensitiveAct (card cu3).
watch out: the main model never sees a picture today: tools/src/registry.ts L383 builds text-only tool results and vision_analyze goes to a side vision model (agent-runtime/src/loop.ts L320-345). pi-ai 1.5.2 already moves tool-result images into a follow-up user message for openai-completions providers (api/openai-completions.js L1059-1110), so only the registry and context pruning need work. Welcome (mission/src/welcome/welcome.ts L238) never writes the `image` capability, and the Nous default preset deepseek/deepseek-v4-flash-0731 is text-only; the computer-use model is deepseek/deepseek-v4.1-flash-1214 (OpenRouter list says text+image).
unverified: whether a helper-started app (Start-Process, ps1 L187) dies when the helper's scheduled task ends (the R75 spike saw it for a one-shot task); PrintWindow frame time on Ryzen; whether Nous serves the 1214 slug. Design: docs/v1.4.0/cu0-computer-use-design.md.
