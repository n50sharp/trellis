---
title: R117 read ops from exploring and ObjectiveSurface.read
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_ec5693d0
id: l-5867f88c
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/browser-ext/src/netcapture.ts
  - aux/packages/mission/src/assist/explore_chat.test.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/mission/src/learn/apilearn.ts
  - aux/packages/mission/src/learn/ops_review.ts
  - aux/packages/mission/src/learn/ops_synth.test.ts
  - aux/packages/mission/src/learn/ops_synth.ts
  - aux/packages/mission/src/learn/ops_verify.ts
  - aux/packages/mission/src/learn/ops_wire.ts
---

Decided: trim large JSON answers in NetCapture/ExtNetCapture (trimJsonBody/cutUtf8) keeping sample + full field list instead of raw byte slicing; gate cross-site GET/HEAD JSON feeds during explore via per-host cached approveHost (one approval per host); keep timer-driven read polls linked to the first control step via firstLinkByEndpoint in ApiLearnService and stamp actAt before orig() in wire_learn.ts hookActor so in-flight fetches never precede step.at; persist tested-working read ops to app-driver-<slug> (with approvedOrigins in app_origins) and wire ObjectiveSurface.read in explorePort.sweep; offer ops review in exploreClosing. Ruled out: 1s lookahead in ApiLearnService (broke apilearn.test.ts pre-step /api/boot expectation). Watch out: endWatch in wire_learn.ts had parameter o shadowing outer LearnWiringOptions (renamed to eo).
