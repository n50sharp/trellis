---
title: D4 absolute IDF-weighted coverage floor min_idf_cov=0.30
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_57013e0a
id: l-e7fe03b3
scope: repo
status: active
replaces: l-863d9d94
src: agent
touches:
  - aux/packages/memory/src/recall.ts
---

decided: Added makeIdfCoverage and RECALL_WEIGHTS.min_idf_cov=0.30 (alongside min_rel=0.30 and min_vec_strong=0.35) in aux/packages/memory/src/recall.ts. For each hit, computes the IDF-weighted share of query content terms (stopwords removed, df via fts_chunks) present in the hit; drops hits below min_idf_cov unless vecScore >= 0.35 or date_hint window matched. Keyword MEMEVAL: abstain=0.875 (up from 0.500), recall_at5=0.786 (up from 0.762), m3_abstain=0.833, m3_recall_at5=1.000.
ruled out: min_rel (r/maxRrf) alone, because keyword queries without identifier tokens have trigramMatch=null (maxPerQuery=1, rank-0 r/maxRrf=1.0) so abstain stayed 0.500; also ruled out min_idf_cov=0.42 which dropped recall_at5 to 0.714 and broke m8-on-02 and recall.test.ts per-list RRF weights (cov=0.401).
watch out: When embeddings are on, strong cosine hits (>= 0.35) bypass min_idf_cov so paraphrases (like organization/organisation) still return; vendored MiniLM model is absent on Ryzen CI so minilm mode was skipped.
