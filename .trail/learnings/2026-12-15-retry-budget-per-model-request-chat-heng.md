---
title: retry budget per model request; chat names the cut
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_6b10a40a
cost: { minutes: 3, tokens: 73870 }
id: l-e55dc606
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/model_call.test.ts
  - aux/packages/agent-runtime/src/model_call.ts
  - aux/packages/aux-node/src/wire_ui_minion.test.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
---

Decided: in executeWithRetryAndFallback (model_call.ts) the retry count restarts when the transcript gained a non-error assistant message since the last failure (answers() compared at each failure, baseline taken before the first prompt), because one turn makes many model calls and a 120 s cut of an unrelated later call must not eat the budget of an earlier one. Three failures with no answer between still end the turn (MAX_PROVIDER_RETRIES, 1/2/4 s backoff). rotateRetried and compressRetried are NOT reset (still once per turn). The page chat's closing line for an error turn (wire_ui_minion.ts, the K31 branch) now says 'The model stopped answering (<why>), so the answer was not finished. What was already done on the page stays done; ...' because the model was still streaming and Kheira cut it, not the connection. Ruled out: a new option or timer; touching the K16 silence guard (it cannot see a streaming reply, separate decision). Watch out: agent_control.test.ts (not owned by this card) still asserts the old 'The model connection broke (boom)' line and must be updated by whoever owns it. Tests: model_call.test.ts (new), wire_ui_minion.test.ts K31 cases.
