---
title: "R149 name strip is one-directional: only the saved name's doubled runs may shrink"
author: Heng
date: 2026-12-07
branch: v1012-r149
id: l-6d2da2a5
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/default_rules.ts
  - aux/packages/mission/src/assist/r149_name_prefix.test.ts
---

decided: stripAgentName (aux/packages/agent-runtime/src/default_rules.ts) strips a leading '<token>:' only when the SAVED name, with some doubled runs shortened, can produce it (Ooverlord -> overlord), built as a per-run {1,n} regex. ruled out: the first version collapsed doubles on both sides, which deleted real words ('Book:' for agent Bok, 'All:' for Al, 'Bobb:' for Bob) in every applyNamePrefix caller (assist.ts, wire_ui_minion.ts). watch out: a reply 'Ooverlord:' for saved name 'overlord' is no longer stripped (reverse direction). Not a fuzzy matcher: keep it narrow. Tests: agent-runtime review_r149.test.ts RV-149a/b/c/d, mission r149_name_prefix.test.ts.
