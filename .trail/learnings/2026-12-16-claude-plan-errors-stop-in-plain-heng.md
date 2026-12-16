---
title: Claude plan errors stop in plain words and never move to a paid model
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_e95b9e41
cost: { minutes: 8, tokens: 134864 }
id: l-22a8307c
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/errors_e1.test.ts
  - aux/packages/agent-runtime/src/model_call.test.ts
  - aux/packages/agent-runtime/src/errors.ts
  - aux/packages/agent-runtime/src/model_call.ts
  - aux/packages/aux-node/src/wire_turns.ts
---

## Decided
On egress profile 'claude' (CLAUDE_PLAN_PROFILE in aux/packages/agent-runtime/src/errors.ts) claudePlanStop turns four answers into an abort: 429 with anthropic-ratelimit-unified-reset (plan window, with the UTC reset time), 401 (sign in again), 402 or 'extra usage' (billing), and the bridge's 503 'Claude Code is not installed'. Any other provider classifies as before.
The classifier alone is not enough for 'no paid fallback': a 404, a 529 or a 5xx after the retries reaches the fallback move, so nextChainModel in model_call.ts only returns a plan model while the current model is on the plan.

## Tried and ruled out
Putting the owner sentence in hint, as the Nous 402/401 stops do: aux-node wire_turns.ts turnError builds the page's error from message only, so the owner would read raw provider JSON. The sentence goes in message.

## Watch out
The rule keys on the profile name 'claude' (fleetd SetupProvider gives the bridge profile that name); renaming the profile turns it off.
Not covered: the side lanes in agent-runtime/src/lane.ts (makeLaneSummarize, makeLaneChat) have their own model-then-fallback loop, so a lane on the plan with a paid fallback can still call the paid model.
Not covered: a failure that arrives as an SSE error event after the stream started has status 200 and no reset header, so it is classified as before.
