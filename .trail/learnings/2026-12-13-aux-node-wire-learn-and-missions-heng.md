---
title: "aux-node wire_learn and missions test merge, shared rigs, coverage proof"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_c40eb2a4
cost: { minutes: 1, tokens: 2316 }
id: l-a6bd0c5c
scope: repo
status: active
replaces: l-5ae00c17
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.test.ts
  - aux/packages/aux-node/src/missions.test.ts
---

Decided: wire_learn.test.ts and missions.test.ts are the keep files for the A3 group 2 and 4 files, titles verbatim. One rig each: missions.test.ts has one fake core (BaseCore; FakeCore adds ledgerReadImported), bootPlanned/bootStarted and runToStep3; wire_learn.test.ts has sweepSetup, layersPane and shopPane. 6262 lines in 27 files became 5531 in 2; the A3 estimate of ~1840 saved lines is not reachable by moving tests, the rest is test bodies. Watch out: BaseCore must NOT get ledgerReadImported, missions.ts takes another read path when the method exists. The start-approval and step-pause switches apply only inside scoped().
Proof on Ryzen, before (f225f38a) vs after: 1068 pass both, sorted spec titles identical. Ruled out: comparing whole-suite --experimental-test-coverage line lists. Node merges coverage across test processes and reported catch lines as covered (apilearn, recorder, service, mission_session) that no old test file ever runs, and timing lines flap between runs. Use a per-file union instead (run each old and new test file alone, union the product lines with count > 0): 0 lines lost, 13 gained. ryzen-test.sh has no coverage flag: use a throwaway clone whose package.json test script runs it.
