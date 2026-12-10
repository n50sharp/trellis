---
title: A new aux-sdk test only runs once index.test.ts imports it
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_da6357bb
cost: { minutes: 1, tokens: 37260 }
id: l-753807f6
scope: repo
status: active
src: agent
---

Decided (R1 rework): aux-sdk/src/relocated_r1.test.ts was written but never ran, because @trellis/aux-sdk's test script runs only src/index.test.ts; added 'import "./relocated_r1.test.ts";' to aux-sdk/src/index.test.ts next to redact.test.ts and fingerprint.test.ts. Tried and ruled out: editing aux-sdk package.json to glob src/*.test.ts (cards may never edit package.json). Watch out: check the pass count after adding a test file (aux-sdk was 34 = index 12 + redact 17 + fingerprint 5 before this); a flat count means the new file is not loaded. Re-run kheira-accept on the final head after any late commit; the gate records the sha it tested.
