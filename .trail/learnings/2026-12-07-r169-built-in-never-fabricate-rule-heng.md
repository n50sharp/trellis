---
title: R169 built-in Never fabricate rule + older default rules.md upgrade
author: Heng
date: 2026-12-07
branch: v1015-r169
id: l-8bd5497f
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/default_rules.ts
  - aux/packages/agent-runtime/src/index.ts
  - aux/packages/agent-runtime/src/loop.ts
---

Decided: withBuiltInRules() in default_rules.ts appends NEVER_FABRICATE_RULE and SKILL_RULE (each only if its marker text is not already in the rules, so a copy in rules.md renders once); applied in loadRules AND in loop.ts buildSystemPrompt input (profile.rules from bus.hello, even empty). isUneditedDefault() matches every earlier default (R31 a348f0fa, D12 89b956d4 = Ryzen's text, R47 four-rule, current) ignoring CRLF/trailing blanks; ensureRulesFile rewrites those to DEFAULT_RULES_TEXT. Ruled out: exact-match === FOUR_RULES_TEXT only (R160), which left Ryzen without rule 5. Watch out: if a default text changes again, add the old one to OLDER_FOUR_RULES_TEXTS in default_rules.ts. Tests: default_rules.test.ts, rules_prompt.test.ts (Ryzen only).
