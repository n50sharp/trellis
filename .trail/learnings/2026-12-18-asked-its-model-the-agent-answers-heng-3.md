---
title: "Asked its model, the agent answers from the prompt's model line, never browses"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_9896f8a4
cost: { minutes: 3, tokens: 38685 }
id: l-3de2d42f
scope: repo
status: active
replaces: l-7a05201f
src: agent
touches:
  - aux/packages/agent-runtime/src/default_rules.ts
  - aux/packages/agent-runtime/src/sprint4.test.ts
---

Decided: md0-b adds OWN_MODEL_RULE (aux/packages/agent-runtime/src/default_rules.ts:56), a separate built-in rule next to NEVER_FABRICATE_RULE, pushed in withBuiltInRules (default_rules.ts:74) only when the text lacks the mark 'Your own model', so a rules.md that copied the built-in block still renders it once. Text: if asked which model you are on, answer from the 'You are running on' line of this prompt; never open a page or run a tool for it. The line itself comes from md0-a (session_store.ts withModelLine, appended after the rules), so the rule refers to it by its wording, not by position. Ruled out: appending the sentence inside NEVER_FABRICATE_RULE (it would change that rule's text and the tests that match it, and an owner rules.md that copied the old Never fabricate block would never get the new sentence because the mark check skips the whole rule). Watch out: (1) the rule names the exact words 'You are running on'; if withModelLine's wording changes, change OWN_MODEL_RULE with it (test md0-b in default_rules.test.ts matches both). (2) Every new built-in rule makes the system prompt longer, and sprint4.test.ts step 3 (budget_cap) then compacts at a different turn and fails 'prefix must be byte-identical after compaction'. With this rule and cap 2200 the test failed on Ryzen (571 pass, 1 fail); this branch now raises it to 2300 (aux/packages/agent-runtime/src/sprint4.test.ts:212, the orchestrator gave this card that file), which passes. v13k (2e06a90a) raised the same cap 2000 to 2200 for the same reason; the next built-in rule will likely need another bump. Not done: no live chat check that the agent stops browsing; only the prompt text is proven by the unit test.
