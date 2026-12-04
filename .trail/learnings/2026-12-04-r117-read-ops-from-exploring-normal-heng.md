---
title: "R117 read ops from exploring, normal change/review save, and ObjectiveSurface.read"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_ec5693d0
id: l-d9f47f77
scope: repo
status: active
replaces: l-5867f88c
src: agent
---

Decided: trim large JSON answers in NetCapture/ExtNetCapture (trimJsonBody/cutUtf8) keeping sample + full field list; gate cross-site GET/HEAD JSON feeds during explore via per-host cached approveHost (one approval per host) and forward approvedOrigins on ApiStoppedEvent; keep timer-driven read polls linked to first control step via firstLinkByEndpoint in ApiLearnService and stamp actAt before orig() in wire_learn.ts hookActor; wire egressFetch in wire_services.ts into both createLearnWiring and bindLearnOps; in bindLearnOps (ops_wire.ts) auto-keep works ops on explore and save via LearnOpsService.save (normal T1 change/review propose path + existing in skillsRoot), merging ops into existing drivers while preserving steps/description/app_origins and bumping patch version; wire ObjectiveSurface.read in explorePort.sweep; offer ops review in exploreClosing. Ruled out: writing app-driver-<slug> directly via fs in wire_learn.ts when bindLearnOps is active (bypassed T1 change/review path); 1s lookahead in ApiLearnService (broke apilearn.test.ts). Watch out: LearnOpsService uses decide(reviewId, opId, { action: 'keep' }), not choose(); endWatch in wire_learn.ts had parameter o shadowing outer LearnWiringOptions (renamed to eo).
