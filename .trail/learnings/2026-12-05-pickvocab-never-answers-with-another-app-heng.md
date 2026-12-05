---
title: "pickVocab never answers with another app's address settings"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_7d09dff2
id: l-5c392f8f
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/vocab.ts
  - aux/packages/aux-node/src/wire_learn.ts
---

Decided (R118 review, orchestrator): mission/src/learn/vocab.ts pickVocab returns the newest vocabulary only for an empty ask; an ask that names no stored app returns undefined, and aux-node wire_learn.ts vocabAnswer then says it has not learned that app's settings and names the apps it knows. Ruled out: falling back to vocabs[0] (answered 'Bank App' with Shop App's keys). Test: vocab_pick.test.ts.
