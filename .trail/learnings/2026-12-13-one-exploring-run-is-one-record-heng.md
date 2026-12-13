---
title: One exploring run is one record; the passes over it live in separate files
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_0d7a2216
cost: { minutes: 18, tokens: 223619 }
id: l-5b48fc7b
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/objective.test.ts
  - aux/packages/mission/src/learn/objective_nav.ts
  - aux/packages/mission/src/learn/objective_items.ts
  - aux/packages/mission/src/learn/objective_features.ts
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/mission/src/learn/objective_items.test.ts
---

Decided: exploreObjectives (learn/objective.ts) only wires newRun() -> seedPass -> featurePass -> itemCardPass -> finish(). The run record is ExploreRun = ReturnType<typeof newRun> in objective_nav.ts (no second interface to keep in step). Imports go one way: objective_nav (page reads, done-checks, press and close-again) <- objective_items (words, seed pass, item cards) <- objective_features <- objective; nav/items/features take only TYPES from objective.ts, so there is no runtime cycle. deriveCheck/evaluateCheck moved to nav for that reason and are re-exported by objective.ts.

Ruled out: keeping done-checks in objective.ts and importing them back (runtime import cycle).

Watch out: itemCardPass finds what the card pass saved with [...saved, ...updated].slice(count before). Once any skill was updated this picks an old updated name instead of the card's new skill, so the seed item the card covers stays 'needs a selection'. It was like that before the split and was kept (same behaviour); the snapshot test 'one run through both passes gives the same result' in objective.test.ts pins it, so a fix must update that snapshot.
