---
title: D4 recall relevance floor min_rel=0.30 and keyword abstain limit
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_57013e0a
id: l-863d9d94
scope: repo
status: active
src: agent
touches:
  - aux/packages/memory/src/recall.ts
  - aux/packages/agent-runtime/src/recall_abstain.test.ts
---

decided: Added RECALL_WEIGHTS.min_rel=0.30 and RECALL_WEIGHTS.min_vec_strong=0.35 in aux/packages/memory/src/recall.ts, dropping hits where r/maxRrf < min_rel unless listCount >= 2, vecScore >= 0.35, or dateMatched (capsule in date_hint window). Proved in aux/packages/agent-runtime/src/recall_abstain.test.ts that loop.ts injects nothing when memory.recall returns [].
ruled out: min_rel > 0.333 (e.g. 0.55) because single-list identifier hits (query 4471, m8-on-03 at r/maxRrf=0.50) and weighted RRF fusion tests (recall.test.ts per-list RRF weights at 1/3=0.333) are dropped. Even at min_rel=0.55, MEMEVAL keyword-mode abstain stayed 0.500 because unanswerable queries without identifiers have trigramMatch=null (maxPerQuery=1, so rank-0 r/maxRrf=1.0).
watch out: Raising MEMEVAL abstain >= 0.83 in keyword-only mode requires a non-RRF-ratio signal (e.g. minimum matched-term ratio or IDF/BM25 floor in porterMatch), since r/maxRrf=1.0 whenever only porter runs. Vendored MiniLM model is absent on Ryzen CI so minilm mode was skipped.
