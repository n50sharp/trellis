---
title: "R117 read ops from exploring: lazy egress, saved drivers keep their steps, kept only when saved"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_ec5693d0
id: l-12f748b9
scope: repo
status: active
replaces: l-d9f47f77
src: agent
touches:
  - aux/packages/mission/src/learn/ops_review.ts
  - aux/packages/mission/src/learn/ops_wire.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/pane/src/driver/netcapture.ts
  - aux/packages/mission/src/learn/apilearn.ts
---

Decided: trim large JSON answers in NetCapture/ExtNetCapture (trimJsonBody/cutUtf8) keeping sample + full field list; gate cross-site GET/HEAD JSON feeds during explore via per-host cached approveHost (one approval per host) and forward approvedOrigins on ApiStoppedEvent; keep timer-driven read polls linked to first control step via firstLinkByEndpoint in ApiLearnService and stamp actAt before orig() in wire_learn.ts hookActor; egressFetch is NOT wired in wire_services.ts: LearnOpsService resolves it lazily (resolveEgressFetch -> nodeLearnedOps()?.egressFetch, set from the node core socket TRELLIS_CORE_SOCKET), and the endWatch fallback uses resolveEgressFetch(o.egressFetch) the same way; in bindLearnOps (ops_wire.ts) auto-keep works ops on explore and save via LearnOpsService.save (normal T1 change/review propose path + existing in skillsRoot), merging ops into existing drivers while preserving steps/description/app_origins and bumping patch version; wire ObjectiveSurface.read in explorePort.sweep; offer ops review in exploreClosing. Ruled out: writing app-driver-<slug> directly via fs in wire_learn.ts when bindLearnOps is active (bypassed T1 change/review path); 1s lookahead in ApiLearnService (broke apilearn.test.ts). Watch out: LearnOpsService uses decide(reviewId, opId, { action: 'keep' }), not choose(); endWatch in wire_learn.ts had parameter o shadowing outer LearnWiringOptions (renamed to eo).
Decided (review cycle 2, orchestrator): LearnOpsService.save (ops_review.ts) keeps an existing driver's steps (oldSteps first; this session's stepWords only for a new driver), because an explore stop always has stepWords and used to overwrite the learned steps. ops_wire.ts bindLearnOps and the wire_learn.ts endWatch fallback report kept ops only when save() resolved, pass its own message (savedMessage) and set saveFailed otherwise; exploreClosing (explore_chat.ts) no longer offers the already-saved ops review for kept ops. Watch out: save() sets the review to 'saved', so decide() afterwards throws E_CONFLICT.
