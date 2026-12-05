---
title: "R118 address vocabulary: 2-3 keys, value meanings, drifting keys ignored"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_7d09dff2
id: l-33a77c86
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/learn/direct.ts
  - aux/packages/mission/src/learn/direct_way.test.ts
  - aux/packages/mission/src/learn/http.ts
  - aux/packages/mission/src/learn/index.ts
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/mission/src/learn/params.ts
  - aux/packages/mission/src/learn/recorder.ts
  - aux/packages/mission/src/learn/replay.ts
  - aux/packages/mission/src/learn/service.ts
---

DECIDED: Extended DirectWay (types.ts, direct.ts) with optional also?: DirectParam[] (up to DIRECT_MAX_KEYS=3) and shared isDriftingKey() so camera/time/scroll keys (lat, lon, alt, t, ts, zoom, etc.) are ignored instead of blocking direct ways. Added vocab.ts (learnVocabFromChange, learnVocabFromSeed, applyVocab, vocabFileStore) to diff control toggles (including delimited multi-value tokens like f -> f,e), name values from control labels and seed address evidence, and store per-app vocabulary in <stateDir>/learn-vocab. Wired into Recorder (records vocab & direct on named control clicks), LearnService (merges multi-step directs via mergeDirectWays and persists vocab), replaySkill (verifies all switch steps or substituted input address), objective.ts (shares isDriftingKey and reports onVocab), http.ts (GET /mission/api/learn/vocab), wire_learn.ts (merges seed & explore vocab, handles address_vocab hint), and app_learn.ts (address_vocab action). RULED OUT: Replacing DirectWay's flat shape (keeping optional also keeps all 1-key skills and tests backward-compatible); hard-coding any app. WATCH OUT: Seed evidence without # or hash defaults to query; node.test.ts:378 has a 2s READY timer that can flake under nice -n 19.
