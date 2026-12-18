---
title: "The prompt names the model each call runs on, as the last line of the system text"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_56a0e44b
cost: { minutes: 1, tokens: 1582 }
id: l-4fd1066c
scope: repo
status: active
replaces: l-6a2dbd0c
src: agent
touches:
  - aux/packages/agent-runtime/src/session_store.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/model_call.ts
  - aux/packages/agent-runtime/src/t046.test.ts
  - aux/packages/agent-runtime/src/md0_model_line.test.ts
  - aux/packages/agent-runtime/src/prefix_stable.test.ts
---

## Decided
v1.3.2 md0-a: every main-lane model call's system text ends with 'You are running on <catalog id>.' It is added in convertToLlm (aux/packages/agent-runtime/src/session_store.ts, withModelLine + the built[0] system rewrite), from entry.activeTurn.effectiveModel at each call, else sessionModelOverride, else rt.defaultModel. convertToLlm runs before every model call, so model.set (loop.ts setModel) and a fallback mid-turn (model_call.ts executeWithRetryAndFallback sets turn.effectiveModel) are named on the next call with no other change.
A fallback call therefore sends system text that differs from the first call in that one line only (claude-test -> claude-fallback); the messages stay identical. t046.test.ts ('503 after the retries moves down the chain') now asserts exactly that, and the comment in model_call.ts (fallback move, ~L448) says so. Both were changed on this branch with the orchestrator's go-ahead, though they are outside the card's owns.

## Tried and ruled out
Putting the line in buildSystemPrompt / prefixParts.persona at createSession: that text is frozen per session and would go stale after model.set or a fallback.
A test that greps the whole request body for the id: it passes without the fix, because body.model holds the id. md0_model_line.test.ts checks the system text only.

## Watch out
The line is LAST in the system text on purpose: the bytes stay the same between turns of one model (prefix_stable.test.ts unchanged and green) and change only with the model.
Not covered: side lanes (lane.ts LANE_SYSTEM), sub_agent / delegate children (buildChildSystemPrompt) and btw (steer.ts uses agent.state.systemPrompt) do not get the line.
