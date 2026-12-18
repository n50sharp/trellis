---
title: "Asked its model, the agent answers from the prompt's model line, never browses"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_9896f8a4
cost: { minutes: 9, tokens: 50220 }
id: l-af4ffebd
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/default_rules.test.ts
  - aux/packages/agent-runtime/src/default_rules.ts
---

Decided: md0-b adds OWN_MODEL_RULE (aux/packages/agent-runtime/src/default_rules.ts:56), a separate built-in rule next to NEVER_FABRICATE_RULE, pushed in withBuiltInRules (default_rules.ts:74) only when the text lacks the mark 'Your own model', so a rules.md that copied the built-in block still renders it once. Text: if asked which model you are on, answer from the 'You are running on' line of this prompt; never open a page or run a tool for it. The line itself comes from md0-a (session_store.ts withModelLine, appended after the rules), so the rule refers to it by its wording, not by position. Ruled out: appending the sentence inside NEVER_FABRICATE_RULE (it would change that rule's text and tests that match it, and an owner rules.md that copied the old Never fabricate block would never get the new sentence because the mark check skips the whole rule). Watch out: the rule names the exact words 'You are running on'; if withModelLine's wording changes, change OWN_MODEL_RULE with it (test md0-b in default_rules.test.ts matches both). Not done here: no live chat check that the agent now stops browsing (live lane, Ryzen chat); only the prompt text is proven by unit test.
