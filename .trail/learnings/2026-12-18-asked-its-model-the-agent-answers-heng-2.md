---
title: "Asked its model, the agent answers from the prompt's model line, never browses"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_9896f8a4
cost: { minutes: 25, tokens: 20720 }
id: l-7a05201f
scope: repo
status: active
replaces: l-af4ffebd
src: agent
touches:
  - aux/packages/agent-runtime/src/default_rules.ts
---

Decided: md0-b adds OWN_MODEL_RULE (aux/packages/agent-runtime/src/default_rules.ts:56), a separate built-in rule next to NEVER_FABRICATE_RULE, pushed in withBuiltInRules (default_rules.ts:74) only when the text lacks the mark 'Your own model', so a rules.md that copied the built-in block still renders it once. Text: if asked which model you are on, answer from the 'You are running on' line of this prompt; never open a page or run a tool for it. The line itself comes from md0-a (session_store.ts withModelLine, appended after the rules), so the rule refers to it by its wording, not by position. Ruled out: appending the sentence inside NEVER_FABRICATE_RULE (it would change that rule's text and the tests that match it, and an owner rules.md that copied the old Never fabricate block would never get the new sentence because the mark check skips the whole rule). Watch out: (1) the rule names the exact words 'You are running on'; if withModelLine's wording changes, change OWN_MODEL_RULE with it (test md0-b in default_rules.test.ts matches both). (2) Every new built-in rule makes the system prompt longer, and sprint4.test.ts step 3 (budget_cap 2200 tokens) then compacts at a different turn and fails 'prefix must be byte-identical after compaction'. Verified on Ryzen: with this rule and cap 2200 the test fails (571 pass, 1 fail); with cap 2300 the whole package passes (572/0). v13k (2e06a90a) raised the same cap 2000 to 2200 for the same reason. The cap bump lives in sprint4.test.ts, outside this card's owns, so it is NOT done on this branch: the card is blocked until a card that owns sprint4.test.ts raises budget_cap to 2300. Not done either: no live chat check that the agent stops browsing; only the prompt text is proven by the unit test.
