---
title: H2 deleted six test-only exports; the generation tests now call db.embeddings directly
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_50129833
cost: { minutes: 8, tokens: 127325 }
id: l-3efb3286
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/restart.test.ts
  - aux/packages/aux-node/src/restart.ts
  - aux/packages/aux-node/src/restart_idle.test.ts
  - aux/packages/pane/src/live/input.test.ts
  - aux/packages/pane/src/live/input.ts
  - aux/packages/aux-sdk/src/redact.test.ts
  - aux/packages/aux-sdk/src/redact.ts
  - aux/packages/mission/src/learn/index.ts
  - aux/packages/mission/src/learn/uia_learn.ts
---

Decided: removed UiaLearnService (mission/learn/uia_learn.ts), SecretStreamScrubber (aux-sdk redact.ts, plus its two private-key regexes), SilenceTimer and SILENCE_MS (pane live/input.ts; controller/lease.ts owns the real 30 s silence timer), createToolRestartBridge (aux-node restart.ts), configureEmbedder (memory config.ts) and fetchModelFiles (memory model-files.ts), with their barrel re-exports and the tests that only tested them. The product never called any of them (git grep -w over aux/ and core/). Kept: uia_learn.ts as a one-line file holding ELEVATED_REASON, because mission/src/openapp/kheira_names.test.ts (not owned by this card) imports it from there; delete the file when that test imports pane's copy. Kept parseMemoryEmbedderConfig (test-only too, but not on the H2 list: v1.3). The generation-switch tests in memory/config.test.ts and the real-model tests in minilm.test.ts and eval.test.ts exercised db.embeddings.setEmbedder, not configureEmbedder, so they stay and call setEmbedder/setHooks directly (a small useEmbedder helper in config.test.ts). The missing-model-files guard_notice test and the HTTP fetchModelFiles test only tested the deleted code and went; verifyModelFiles ok/missing/corrupt is still covered in minilm.test.ts with files written to disk. Watch out: no embedder is wired in product at all (nothing calls db.embeddings.setEmbedder), so memory stays keyword-only until a loader is wired; scripts/fetch-model.sh and modelManifest do the download at release build. Do not re-add a second wiring copy: wire one when needed.
