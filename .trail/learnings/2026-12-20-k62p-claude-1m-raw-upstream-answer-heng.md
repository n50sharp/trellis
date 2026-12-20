---
title: "k62p Claude [1m]: raw upstream answer now logged, sentence names the 1M variant; cause still unproven"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_0cc3a1f3
cost: { minutes: 25, tokens: 96042 }
id: l-930f723c
scope: repo
status: active
replaces: l-ceeddeac
src: agent
touches:
  - aux/packages/agent-runtime/src/errors.ts
  - aux/packages/agent-runtime/src/model_call.ts
  - aux/packages/agent-runtime/src/errors_e1.test.ts
  - aux/packages/agent-runtime/src/model_call.test.ts
---

DONE: errors.ts claudeUpstreamLog (cut to 500 chars, sk-ant/Bearer/x-api-key removed) is called from model_call.ts after classifyProviderError for every failed call on egress_profile claude, one JSON warn line 'claude upstream answer' with agent, model, status, raw, to stderr like the other aux warnings (so it lands in trellis-aux.log). ClassifyOptions.modelId (turn.effectiveModel.id) lets claudePlanStop say 'the 1M-context variant (<id>) needs extra usage on this plan' when the id ends in [1m] and the stop is 402 or /extra usage/; other ids keep the generic sentence. Tests: errors_e1.test.ts 'k62p Claude [1m] extra usage' and model_call.test.ts 'k62p turn' (red on main: missing export and no log line; green after, agent-runtime 578 pass 0 fail on Ryzen). NOT DONE / NOT PROVEN: the cause. On the real claude 2.1.351 the bridge argv sends the same request for [1m] and plain (body.model plain, no context-1m beta), a 220K prompt on [1m] was answered, so no bridge change was made (card default 'stop asking for 1M' has nothing to stop on the wire). Guess, unverified: the failure is the CLI under the SYSTEM account, or a long mission conversation, or an Anthropic rule change; the claude.exe binary contains the text 'Extra usage is required for long context'. A bridge-side strip of the [1m] suffix would be a guess fix: do not ship it before the new log line shows the raw text from a live failure on Ryzen. WATCH OUT: the owner sentence for [1m] states the cause as fact when the status/text says extra usage; if the log shows another text, revisit claudePlanStop in errors.ts.
