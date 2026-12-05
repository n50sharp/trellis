---
title: R120 explore and D96 safety judge verb + object
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_41449825
id: l-1e4d467f
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/explore.test.ts
  - aux/packages/mission/src/learn/explore.ts
  - aux/packages/mission/src/learn/explore_sweep.test.ts
  - aux/packages/mission/src/learn/skilltest.test.ts
  - aux/packages/mission/src/learn/skilltest.ts
---

Decided: extracted isRiskyByVerbAndObject in aux/packages/mission/src/learn/risk.ts and shared it between exploreCheck (explore.ts) and unsafeReason (skilltest.ts), adding reset/resets/clear/clears to both risky verb lists. Why: bare verb matching refused safe camera/view/filter/zoom/layer resets because of the word 'reset'. Ruled out: duplicating regex logic in explore.ts and skilltest.ts or allowing reset/clear on unknown objects, because unknown objects could mutate user state. Watch out: a label containing both a safe object and a risky object or another risky verb (e.g. Reset view data, Delete view) must stay refused.
