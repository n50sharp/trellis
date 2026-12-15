---
title: "retry budget per model request; chat names the cut (K35, final)"
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_6b10a40a
cost: { minutes: 1, tokens: 1163 }
id: l-f1246426
scope: repo
status: active
replaces: l-e55dc606
src: agent
---

Decided: executeWithRetryAndFallback (model_call.ts) resets retryCount to 0 when the transcript gained a non-error assistant message since the previous failure, so each model request in a turn gets its own MAX_PROVIDER_RETRIES (1/2/4 s backoff); three failures with no answer between still end the turn. wire_ui_minion.ts closing line for an error turn is now 'The model stopped answering (<why>), so the answer was not finished. What was already done on the page stays done; send it again if it did not work.' (clipped as before; No-agent and owner-stop paths and tab release unchanged). Ruled out: new option/flag; touching the K16 silence guard (cannot see a streaming reply, separate decision) and the runaway-stream cause (K36). Done: agent_control.test.ts:43 now asserts the new line (it was owned by this card via the FIX FIRST note). Proof: new K35 model_call tests and the K31 wire_ui_minion closing-line tests fail on the old source (Ryzen run on old source + new tests: aux-node 4 fail, agent-runtime 2 fail) and pass after (aux-node 1126, agent-runtime 473, 0 fail). Watch out: any other test or UI text that matched 'The model connection broke' must follow the new wording; none left in aux/packages.
