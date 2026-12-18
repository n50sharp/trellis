---
title: "The prompt names the model each call runs on, as the last line of the system text"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_56a0e44b
cost: { minutes: 1, tokens: 10806 }
id: l-6a2dbd0c
scope: repo
status: active
replaces: l-98be6881
src: agent
touches:
  - aux/packages/agent-runtime/src/session_store.ts
  - aux/packages/agent-runtime/src/t046.test.ts
---

Decided (v1.3.2 md0-a): every main-lane model call's system text ends with 'You are running on <catalog id>.' Added in convertToLlm (aux/packages/agent-runtime/src/session_store.ts, withModelLine + the built[0] system rewrite), from entry.activeTurn.effectiveModel at each call, else sessionModelOverride, else rt.defaultModel. convertToLlm runs before every model call, so model.set (loop.ts setModel) and a fallback mid-turn (model_call.ts executeWithRetryAndFallback sets turn.effectiveModel) are named on the next call with no other change. Ruled out: putting it in buildSystemPrompt / prefixParts.persona at createSession, which is frozen per session and would go stale after model.set or a fallback. Watch out: the line is LAST in the system text on purpose; the bytes stay the same between turns of one model (prefix_stable.test.ts unchanged and green) and change only with the model. NOT DONE / open: t046.test.ts:172-176 ('503 ... keeps the prefix') asserts a fallback call sends the same system text as the first call; that is the old rule ('the model is told nothing new', also the comment in model_call.ts ~L448), and md0-a step 2(3) requires the opposite, so t046 fails until its line 175 expects the system to differ only by the model line (file outside this card's owns, so left as is). The model_call.ts ~L448 comment is stale for the same reason. Not covered: side lanes (lane.ts LANE_SYSTEM), sub_agent / delegate children (buildChildSystemPrompt) and btw (steer.ts uses agent.state.systemPrompt) do not get the line. A test that greps the whole request body for the id passes without the fix (body.model holds it); md0_model_line.test.ts checks the system text only.
