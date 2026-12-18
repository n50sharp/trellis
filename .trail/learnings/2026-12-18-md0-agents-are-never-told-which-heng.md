---
title: "md0: agents are never told which model they run on"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_35689faa
cost: { minutes: 12, tokens: 101099 }
id: l-e0d503fd
scope: repo
status: active
src: agent
touches:
  - docs/v1.3.2/md0-own-model.md
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/session_store.ts
  - aux/packages/mission/src/assist/prompts.ts
---

Decided: the Overlord chat and the n-local mission worker cannot name their model because no prompt part carries it: buildSystemPrompt (agent-runtime/src/loop.ts:127-134) is persona+rules+role, assistNote (mission/src/assist/prompts.ts:59-96) has no model field in PromptExtras, default_rules.ts has no model rule. Proven by 3 chat runs and 1 mission run on Ryzen 18 Dec (docs/v1.3.2/md0-own-model.md). The model is known to the code (effectiveModel loop.ts:584, readConfiguredModel assist.ts:547, the owner-only 'New chat started ... model X' line assist.ts:813) but never given to the agent. Ruled out: a rule that refuses it (the never-fabricate rule default_rules.ts:51 only makes the agent say 'not verified'). Watch out: not proven that no tool returns it (text search of tool names only); the full minion task prompt (fleet/src/minion/intake.ts) was not read; effort per model (types.ts:174 reasoningEffortOf) was code-read only, not run live; Hermes comparison not done; 1 of 3 mission runs done. Chat guessed 'Claude' from the fleet console while the profile model is deepseek/deepseek-v4.1-flash.
