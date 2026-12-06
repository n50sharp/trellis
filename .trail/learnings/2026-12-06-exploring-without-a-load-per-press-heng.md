---
title: Exploring without a load per press needs a re-read start view
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_fc146d42
cost: { minutes: 1, tokens: 13721 }
id: l-d8f30d3b
scope: repo
status: active
replaces: l-9db2ec28
src: agent
touches:
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/mission/src/learn/appwide.ts
  - aux/packages/mission/src/learn/explore.ts
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/types.ts
  - aux/packages/mission/src/learn/objective_d108g.test.ts
  - aux/packages/mission/src/learn/objective.test.ts
  - aux/packages/mission/src/learn/skilltest.test.ts
---

## Decided
exploreObjectives (learn/objective.ts) loads the app again only when settle() cannot bring the start view back. What made that work on a real 3D app:
- the start view is what the LAST load showed (startViews), not the first look: a one-time welcome card otherwise made every check fail, so every press still loaded;
- a skill's start address and the reload address are the clean start view's (home()): the app writes layer and panel state into the address, and every switch skill failed its test from it;
- LearnService.verify waits for the page to be ready and puts a first-visit card away with Escape before step 1;
- switchBack() turns a layer off even while it reads ENABLING, or layers pile up and each later press gets slower;
- a plain button that brought up on/off switches is pressed again to close its panel, else later skills are saved without the step that opens it (aux-node wire_learn_d108j.test.ts caught this);
- order: chrome and anything that may raise a browser box last (mayRaiseBox: NEW SCENE opened window.prompt and froze the page), panels take turns of PANEL_TURN, two-deep after one-deep.

## Tried and ruled out
Switches always first: one panel of thirty switches used the time before Draw, Import or map styles. Seed words ranking deep controls: eight story steps jumped the queue. The 5 Dec run alone (commit 3d490c05d3) scored covers=14 working=10; runs on the way scored covers 11 to 21, working 7 to 15, so one run is a noisy measure.

## Watch out
Last measure, after merging main (ad7e0fc86b, bench/explore-score/results/2026-12-06-ad7e0fc86b.json): covers=31 of 44, working=15. Covers includes main's new scorer and app-tool skills, so do not compare it with the earlier numbers as this change alone. Working is still under the 20 aimed for: some live layers need feeds or keys the bench lacks, and many tool skills answer from the screen. The only code-side commit after that run (fa9c5908) is tests only.
