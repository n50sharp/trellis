---
title: "R75-3 Learn API: stop turns calls into ops, one check each, review card, save as new app-driver version"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_435ef9ac
cost: { minutes: 29, tokens: 371028 }
id: l-a7cc6d80
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/ops_synth.ts
  - aux/packages/mission/src/learn/ops_verify.ts
  - aux/packages/mission/src/learn/ops_review.ts
  - THIRD_PARTY_NOTICES.md
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn.test.ts
  - aux/packages/mission/src/learn/apilearn.ts
  - aux/packages/pane/src/driver/netcapture.ts
  - aux/packages/skills/src/ops.ts
  - aux/packages/skills/src/driver.ts
---

Decided: a stopped Learn API session (ApiLearnService.finish) hands its masked calls and the Watch-me step timeline to a synthesizer set with setSynthesizer (ops_wire.ts bindLearnOps), NOT to wire_learn (not in this card's owns). Flow: ops_synth.ts synthesizeOps groups calls by method+host+path(+GraphQL op), finds slots by repeat-diff and by owner-typed values, names them in plain words, runs validateAppOp so a candidate that save would refuse is listed as refused; writes are only listed as seen-not-saved. ops_verify.ts replays each op ONCE with fetch() inside the page over the pane's own CDP session (pageFetch, Runtime.evaluate), paced ~1s per host, 429 leaves the rest unchecked. ops_review.ts LearnOpsService holds the review (Keep/Drop/Rename, failed ones cannot be kept), save() builds app-driver-<slug> with proposeDriverChange (+ patch version bump, old ops and steps kept) and sends it through a propose port; wire_services.ts proposeThroughNode uses the node's change.propose bus method (minion T1 path), else writes the new version through SkillStore (overlord has no change.propose bus method; the owner's Keep+Save is the approval). assist/learn_review.ts is the chat route (GET /mission/api/assist/learn-reviews, POST /mission/api/assist/learn-review); the card UI is R75-9. SKILL_SUBDIRS in skills/loader.ts now allows ops/. Ledger kinds op_proposed/op_verified/op_saved added (events.go, events.json). Ruled out: porting API-Anything learn.ts (2294 lines on its own Step/Trigger types) - only the idea of finding an argument value inside the request is reused, noted in THIRD_PARTY_NOTICES.md; a second approval card for the verify replay (the brief wants it inside the same Apprentice approval); keeping typed text in the stored capture (it stays out of the blob and the ledger, only in memory for synthesis). Watch out: (1) R75-2 was not on main when this was built: this branch merged t_efba3fc7 (a3a82ad0) and resolved wire_learn.ts/.test.ts conflicts with D41 by keeping both; main's version wins when R75-2 lands. (2) netcapture CapturedCall.host has NO port, so compare own host via new URL(call.url).host (http://host:8080 apps). (3) checks shapes chosen here: {type:status,min,max} and {type:json,path,exists|nonEmpty}; extract paths use dots and [*]; R75-4/R75-5 must read them with ops_verify getPath/runChecks. (4) SkillStore append takes an ARRAY of events; skills root is TRELLIS_SHARED_SKILLS_DIR when set (tests that run prepareSkillsHome set it, clear it first). (5) an extract field named token/password/auth trips the secret scan and the op is refused on purpose. (6) aux-node and agent-runtime suites are flaky when the host load is high (several wire_learn / minion approval / loop tests time out); all pass with --test-concurrency=2.
