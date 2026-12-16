---
title: "A reply that is only thinking gets one nudge, then an honest line"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_c2f4dd81
cost: { minutes: 7, tokens: 129046 }
id: l-c805385b
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/model_call.test.ts
  - aux/packages/agent-runtime/src/turn_stop.test.ts
  - aux/packages/agent-runtime/src/model_call.ts
  - aux/packages/agent-runtime/src/turn_stop.ts
  - aux/packages/agent-runtime/src/loop.ts
---

Decided: executeWithRetryAndFallback (agent-runtime/src/model_call.ts) treats a final reply with no non-space text and no toolCall block as unfinished: after stopReason length it drops the reply from agent.state.messages and calls agent.continue() once; a second empty reply sets TurnStop no_answer (weakest row of STOP_TABLE, turn_stop.ts) so finalizeTurn says the fixed line. maxTokensFor falls back to the catalog model's max_output before DEFAULT_MAX_OUTPUT. Ruled out: removing the thinking from agent.state.messages only, because convertToLlm (session_store.ts) rebuilds every request from the context compiler and ignores it; the drop and the nudge line are applied in modelStream (withNudge). The nudge is not ledgered or ingested. Watch out: nudgedAt stores turn.turnsUsed, so the line rides the one extra request and its error retries and is gone after the next reply. A length stop WITH a tool call never reaches this: pi fails the truncated calls and asks again itself. Not done: why the model loops; the page-chat framing; delegate_task helpers and the background agent (sub_agent.ts) have their own stream and get neither the nudge nor the max_output fallback; turn_outcome still records stop reason end for the no_answer line; not measured on a real install.
