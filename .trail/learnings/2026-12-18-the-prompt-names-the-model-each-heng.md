---
title: "The prompt names the model each call runs on, as the last line of the system text"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_56a0e44b
cost: { minutes: 17, tokens: 101067 }
id: l-98be6881
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/md0_model_line.test.ts
  - aux/packages/agent-runtime/src/session_store.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/model_call.ts
  - aux/packages/agent-runtime/src/prefix_stable.test.ts
  - aux/packages/agent-runtime/src/model_call.test.ts
---

Decided (v1.3.2 md0-a): every main-lane model call's system text ends with 'You are running on <catalog id>.' Added in convertToLlm (aux/packages/agent-runtime/src/session_store.ts, withModelLine + the built[0] system rewrite), from entry.activeTurn.effectiveModel at each call, else sessionModelOverride, else rt.defaultModel. convertToLlm runs before every model call, so model.set (loop.ts setModel) and a fallback mid-turn (model_call.ts executeWithRetryAndFallback sets turn.effectiveModel) are named on the next call with no other change. Ruled out: putting it in buildSystemPrompt / prefixParts.persona at createSession, which is frozen per session and would go stale after model.set or a fallback. Watch out: the line is LAST in the system text on purpose; the frozen prefix bytes stay the same between turns of one model (prefix_stable.test.ts unchanged and green) and change only with the model, where the provider cache is not shared anyway. The comment in model_call.ts ~L448 ('the model is told nothing') still holds for the fallback notice; only the model line changes. Not covered: side lanes (lane.ts LANE_SYSTEM), sub_agent / delegate children (buildChildSystemPrompt) and btw do not get the line. A test that greps the whole request body for the id passes without the fix (body.model holds it); md0_model_line.test.ts checks the system text only.
