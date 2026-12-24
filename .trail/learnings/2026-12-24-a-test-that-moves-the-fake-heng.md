---
title: "A test that moves the fake clock waits for the model request, not a fixed time"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_8d0e8b59
cost: { minutes: 3, tokens: 65469 }
id: l-a7527255
scope: repo
status: active
src: agent
touches:
  - auxiliary/packages/agent-runtime/src/wall_r87.test.ts
  - auxiliary/packages/agent-runtime/src/test-harness.ts
---

## Decided
toolTurn in auxiliary/packages/agent-runtime/src/wall_r87.test.ts moves the fake clock inside the step function it gives to enqueueStep. The fake upstream (startFakeCoreAndUpstream in test-harness.ts) calls that function when it has the whole model request and before it writes any answer. So the turn has already taken its start time (startedAt in loop.ts, AgentRuntime) and the tool call cannot have gone out yet. The wait for that request is limited to 10 s with its own error text.

## Tried and ruled out
A fixed wait of 30 ms after turn.run: on a busy machine the turn had not started, startedAt was taken after the jump, the cap was never reached and stop_reason was 'end' instead of 'wall_cap'. A longer fixed wait only moves the limit, and the old 120 ms delay of the tool call was a second race against it.

## Watch out
Only toolTurn was changed. delegateTurn in the same file still waits for the delegate_start ledger event and holds the child's tool call for a fixed 200 ms; it was not seen failing. No product code and no expected value was changed.
