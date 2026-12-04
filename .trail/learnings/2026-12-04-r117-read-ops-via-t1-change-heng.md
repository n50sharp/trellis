---
title: R117 read ops via T1 change path and nodeLearnedOps egressFetch
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_ec5693d0
id: l-02aed454
scope: repo
status: active
replaces: l-5867f88c
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_readops.test.ts
  - aux/packages/mission/src/learn/apilearn.ts
  - aux/packages/mission/src/learn/ops_review.test.ts
  - aux/packages/mission/src/learn/ops_review.ts
  - aux/packages/mission/src/learn/ops_wire.ts
---

Decided (rework): never write app-driver-<slug> directly with fs.writeFile in wire_learn.ts endWatch. Instead, ApiLearnService passes approvedOrigins in ApiStoppedEvent to ops_wire.ts bindLearnOps, which verifies and proposes kept read ops through LearnOpsService.save and the T1 change path (propose). LearnOpsService.save preserves existing app_origins, oldDescription, oldSteps, and bumps version with bumpPatch instead of resetting to 0.1.0. Resolve egressFetch via nodeLearnedOps()?.egressFetch or TRELLIS_CORE_SOCKET in wire_learn.ts (resolveEgressFetch) and ops_wire.ts (resolveEgressFetch) so public auth:none ops verify and run in production without editing wire_services.ts, and use skillsRootDir (SHARED_SKILLS_ENV) consistently. Ruled out: editing wire_services.ts (not in owns:). Watch out: LearnOpsService uses ops.decide(id, opId, { action: 'keep' }), not ops.choose.
