---
title: "R121: exploring coverage report in closing and seed_list (touches coverage.ts; untested skills)"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_2e26d31e
id: l-ccd7a233
scope: repo
status: active
replaces: l-f899ba20
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_coverage.test.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/mission/src/assist/explore_chat_coverage.test.ts
  - aux/packages/mission/src/learn/coverage.test.ts
  - aux/packages/mission/src/learn/coverage.ts
  - aux/packages/mission/src/learn/explore.ts
  - aux/packages/mission/src/learn/index.ts
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/mission/src/learn/seed.ts
  - aux/packages/mission/src/learn/coverage.ts
---

Decided: added SeedCoverageItem, classifyNotReached, sortCoverageMostUsefulFirst, applyTestRunsToCoverage, and formatCoverageReport in aux/packages/mission/src/learn/coverage.ts; tracked per-seed-item coverage in exploreObjectives (objective.ts), updated covered->failed when D96 verify reports not_working in exploreClosing (explore_chat.ts) and wire_learn.ts, and attached coverage to SeedList so seedText (seed.ts) shows it in chat on app_learn seed_list. Ruled out: separate coverage store file (storing optional coverage on SeedList reuses seedFileStore with 0600 permissions and zero new store wiring). Watch out: in objective.ts, refused change items call overlap() to mark matching controls done so later sweeps don't press them, so a change seed sharing a noun with a read seed can hide the read control if not distinct.
Decided (review, orchestrator): coverage.ts applyTestRunsToCoverage marks a covered item whose D96 test run was untested as untested; formatCoverageReport says 'saved, not tested yet: <why>' for it, never 'covered'.
