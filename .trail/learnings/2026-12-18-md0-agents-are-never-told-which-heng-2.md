---
title: "md0: agents are never told which model they run on (rework: 3 worker runs, effort, Hermes)"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_35689faa
cost: { minutes: 20, tokens: 111332 }
id: l-1984ae82
scope: repo
status: active
replaces: l-e0d503fd
src: agent
touches:
  - core/internal/ledger/ledger.go
---

Decided: the cause is the prompt, not a tool or a rule. Neither the Overlord chat turn (assistNote, prompts.ts:59-96; loop.ts:127-134 buildSystemPrompt) nor a mission worker turn (stepTurnText, mission/src/runner/turn_text.ts:344-367, plus persona) names the model; the model is only a setting (Run.model, run.ts:430). Hermes does name it: agent/system_prompt.py:520-538 appends 'Model: <agent.model>' to the system prompt, so the fix (md0-a) belongs in the runtime (loop.ts effectiveModel :584, session_store.ts frozen prefix), covering chat and worker in one change. Verified on Ryzen 1.3.1: chat 3 of 3 and mission worker 3 of 3 said they cannot read their model; worker tried shell env/printenv (E_POLICY_FORBID) and recall, found nothing. Effort per model: GET /mission/api/welcome shows claude-sonnet-5-5[1m]=high, models.toml has reasoning_effort=high; model_call.ts:201-205 sends it only when reasoningEffortOf (types.ts:174) allows; the V13J tests model_call.test.ts:1477-1505 were read, not run. Ruled out: H3 (no rule mentions the model; the refusal is the never-fabricate rule in default_rules.ts:51). Watch out / NOT done: no raw first-request dump of a worker turn (ledger payload is encrypted, core/internal/ledger/ledger.go:38-54; ledger_events has no text); no live call on a reasoning model so effort-on-the-wire is unseen; only deepseek/deepseek-v4.1-flash was asked. The same reply ended the mission done, blocked, done (m-01MA3JVKTE22N78ZFNJSVE9ZV5, m-01MA3N01MAEET7H2YGF0KDR5F0, m-01MA3NDFWVJZTR3DZ6KCHPYPQP): goal judgement is inconsistent, card md0-c. The Ryzen test box was not used (diagnosis card).
