---
title: v1.1.2 X5 explore try info logging in objective.ts and wire_learn.ts
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_622df34b
id: l-978ec73e
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/aux-node/src/wire_learn.ts
---

decided: Added optional onTry callback (ExploreTry: item, way, outcome, presses, ms) to exploreObjectives in aux/packages/mission/src/learn/objective.ts, and wired it in aux/packages/aux-node/src/wire_learn.ts createLearnWiring (new logger?: Pick<Logger, 'info'> defaulting to aux-sdk createLogger()) to emit one info line msg 'explore try' with safeOrigin(w.app.origin), item, way, outcome, presses, and seconds (1 decimal). ruled out: Logging via wire_learn.ts o.log (stderr string callback) or logging alreadyCovered/plan-skipped items, which would spam 0ms non-tries. watch out: Guard o.now() calls for onTry timing with if (o.onTry) in objective.ts; coverage.test.ts counts exact o.now() invocations (++nowCalls >= 7) and fails if extra o.now() calls are made when onTry is unset.
