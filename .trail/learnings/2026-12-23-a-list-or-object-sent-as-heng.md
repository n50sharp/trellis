---
title: A list or object sent as text is decoded before pi checks the arguments
author: Heng
date: 2026-12-23
branch: sf/trellis-harness/t_8ac6bbee
cost: { minutes: 13, tokens: 163422 }
id: l-8cb90923
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/arg_text.test.ts
  - aux/packages/agent-runtime/src/arg_text.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/model_call.test.ts
---

Decided: decode in pi's prepareArguments, added by decodingRegistry (aux/packages/agent-runtime/src/arg_text.ts) around the registry built in aux/packages/agent-runtime/src/loop.ts. prepareArguments runs before pi's argument check, beforeToolCall and the core's policy.decide, so what is approved is what runs; it covers the chat agent and delegated helpers (delegate.ts uses the same registry). The assistant reply on record keeps the model's text. Why it matters: pi's check coerces, so a list as text passed as ONE item holding the raw text; an object as text was refused.
Rule: decode only where every schema choice at that place rejects text and one takes the wanted kind. Anything not pinned by type/const/enum counts as taking text (no type, allOf, a $ref outside '#/', so pi-schema recursive() schemas are not decoded). The log names tool and path; a key the schema does not name is logged as '*'.
Ruled out: rewriting the reply in model_call.ts modelStream: it would miss helpers (sub_agent.ts has its own stream) and change the transcript. Decoding in ToolRegistry.runTool: too late, pi has already wrapped the list.
Watch out: a new way to run a model's tool call that skips toAgentTools gets no decoding. NOT covered: execute_code calls (loop.ts calls registry.runTool directly) and the background review's own registry (background/jobs.ts); by the code, not run, their strict validator refuses text rather than wrapping it. Broken JSON for a list field still passes pi's check as one item (mending it was out of scope).
