---
title: "Source bench SC1-SC13: bench host stands in for the node, SC1 honestly fails"
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_9d43e936
cost: { minutes: 29, tokens: 159882 }
id: l-26a77e7c
scope: repo
status: active
src: agent
touches:
  - bench/source-score/cases.mjs
  - bench/source-score/test/cases-fake.test.mjs
  - bench/source-score/test/fixture-app.test.mjs
  - bench/source-score/test/fixtures.test.mjs
  - bench/source-score/test/no-product-import.test.mjs
  - bench/source-score/test/run.test.mjs
  - bench/source-score/test/scripts.test.mjs
  - bench/source-score/test/source-lib.test.mjs
  - bench/source-score/README.md
---

Decided: bench/source-score runs on Ryzen against a bench host (host.mjs) that mounts the product's own createSourceChat/createSourceReviews, handleLearnReviewHttp and handleLearnHttp on the real route names; only the assist routes, the approval list and three hook routes (source-test/app,state,skills,reset) are bench stand-ins, because Kheira's install on Ryzen is out of bounds and the real node needs a realm. Cases that need a hook SKIP against a real page, never pass. Same lock file as bench/explore-score (both use Chrome port 9339 and app port 42003). Result on Ryzen 6 Dec (results/2026-12-06-094e99d2dd.json): SC2-SC8, SC11, SC12 pass; SC1 FAILS honestly: 26 skills saved in 50 s, covers 16/44 working 16 (mark 24/20), because 10 skills share an ability (duplicates, e.g. aircraft info + track both C6) and about 13 commands were not saved. SC9, SC10, SC13 skip (need a real node, a mission route, a model). Tried and ruled out: scoring SC1 from the plain skills list (name only, 14/44); the host now gives the explore bench's scorerSkill row (goal + done-check). Watch out: aux-node/src/wire_source_chat.ts createNodeSourceChat passes no audit and no say to createSourceChat/createSourceReviews, so a real node writes no source_* ledger events: SC4's 'ledger shows .env skipped' only holds on the bench host until that is wired. Hook routes must be answered before handleLearnHttp (its /mission/api/learn prefix swallows unknown paths as session ids). Reuse: bench/explore-score run-on-ryzen.sh, remote-run.sh, score-lib.mjs, explore-lib.mjs fileSkillStore/scorerSkill (copied pattern/imported); Hermes tests/tools/test_skills_guard.py + test_threat_patterns.py injection lines and secret file names in fixtures.mjs; pi: nothing fits (searched pi dist for bench/poll helpers; no scoring there); Trail ask found no second copy of a redaction or scan to reuse.
