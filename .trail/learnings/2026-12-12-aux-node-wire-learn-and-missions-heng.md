---
title: aux-node wire_learn and missions test merge
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_c40eb2a4
cost: { minutes: 9, tokens: 49790 }
id: l-5ae00c17
scope: repo
status: active
src: agent
---

Decided: wire_learn.test.ts and missions.test.ts are the keep files; the 16 wire_learn_d*/r*/goal/hold/... and 9 missions_r*/d*/v*/pinned_stop files named in A3 groups 2 and 4 were merged in with every test() title verbatim (card ids stay for CHANGELOG greps). Proved on Ryzen: aux-node suite before (f225f38a) and after (348329f1) both pass 1068, skipped 1, and the sorted spec title lists (1089 lines) are an empty diff. Ruled out: merging the other wire_learn_* / missions_* topic files (arrival, readops, tools, report, rerun...): they are other groups (t3), not release/card splits. Watch out: missions.test.ts mission start-approval and step-pause process-wide switches apply only inside scoped() while a test of those groups runs; a new test needing them must use scoped(), else it leaks into neighbours. Coverage run (node --test --experimental-test-coverage) was not done: ryzen-test.sh has no coverage flag; the moved tests are byte-identical so no product line should lose coverage.
