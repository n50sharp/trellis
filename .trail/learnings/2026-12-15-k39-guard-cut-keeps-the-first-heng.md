---
title: K39 guard cut keeps the first complete tool call
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_e4b38aea
cost: { minutes: 10, tokens: 102719 }
id: l-05068a16
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/model_call.test.ts
  - aux/packages/agent-runtime/src/model_call.ts
---

Decided: in model_call.ts modelStream, when the K37 guard fires and the reply's FIRST tool call is complete, push done (stopReason toolUse) built by keepUpToFirstCall (content cut after that call, then sanitizeFusedMessage) instead of error + same-request retry; still one guard_notice ('...; reply kept up to its first tool call'). Incomplete first call or no call: unchanged error + K35 retry. Caller abort still wins. Why: live 1.2.7 retries of the same request ran away again 73% of the time. 'Complete' = toolcall_end seen OR the concatenated toolcall_delta text JSON.parses to an object (per contentIndex). Ruled out: toolcall_end alone, because pi openai-completions (deepseek) only emits toolcall_end when the whole stream finishes, so a cut stream never has one; the OpenAI layout also reuses ONE text block (post-call runaway text lands in the block before the call). Watch out: the old K37 (a) tests that expected a retry with no tool call were changed to expect the first call kept; positive control is K39 (c) (cut arguments -> retry, nothing run). Blocks are shallow-cloned because pi's partial is a live object the aborted producer may still touch. Not done: anything about why the model runs away, the K16 silence guard.
