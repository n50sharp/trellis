---
title: Recall planning for follow-ups and past episodes is rules only in the turn
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_3e3668a9
cost: { minutes: 28, tokens: 303471 }
id: l-20f0cb82
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/recall_query.test.ts
  - aux/packages/memory/src/recall_m3.test.ts
  - aux/packages/agent-runtime/src/bus-tools.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/recall_query.ts
  - aux/packages/aux-node/src/memory.ts
  - aux/packages/context/src/types.ts
  - aux/packages/context/src/view.ts
  - aux/packages/memory/src/recall.ts
  - aux/packages/aux-node/src/memory_m3.test.ts
---

## Decided
- agent-runtime/src/recall_query.ts planRecall is pure rules, no model (design 6.9 C6, 9 Dec): a follow-up (under 60 chars, or it/that/again/the same...) gets a second query = previous user text head (200 chars) + prompt; loop.ts keeps SessionEntry.lastUserText (last non-trivial prompt). The bus gets query (raw) + queries [raw, expanded] + sources [item, capsule] + max_capsules (1, or 2 when temporal) + date_hint {from,to}.
- memory/src/recall.ts recall fuses all query texts by RRF and normalises relevance by the best ONE query can reach (maxPerQuery), so a single query scores exactly as before and a hit found by both queries ranks higher. Capsules of the date_hint window are found by an extra date list (chunks source=capsule by ts) and get RECALL_WEIGHTS.date_boost 0.3. A capsule's day = the ISO dates in its text, else its ts day and the day before (capsules are written after their period).
- With max_capsules set, a capsule outside the date window needs capsule_min_terms (2) shared word stems (5-letter prefix, words with a letter only) with the queries: this kept abstain at 0.500 (one shared word like 'cluster' pulled a day summary into an unanswerable ask).
- Reused: mnemosyne core/query_intent.py classify_intent (INTENT_PATTERNS, scoring) and core/temporal_parser.py parse_nl_date/extract_temporal (ported to TS, plus a day window). Hermes plugins/memory/query_rewrite.py NOT used (model call).
- Measured on Ryzen (keyword mode, C2 fixture, 50 cases + 4 rule cases): follow_up 0.625 -> 1.000, temporal 0.000 -> 1.000, recall_at5 0.696 -> 0.978, mrr 0.643 -> 0.915, abstain 0.500 = 0.500, other abilities unchanged, injected tokens avg 81 / p95 136, 0 model calls.
## Tried and ruled out
- New cases in memory/src/evalset/cases-m3.json: loadEvalCases reads every cases-*.json, and eval.test.ts pins exactly 50 cases and reply_bench.test.ts takes the first 30 by file name, so the 4 extra M3 cases live inline in agent-runtime/src/recall_query.test.ts.
## Watch out
- eval.ts runEval (the C2 MEMEVAL line) still sends the raw ask with items only, so its recall_at5/temporal numbers do not move; the M3 numbers are the 'MEMEVAL m3_*' lines from recall_query.test.ts.
- In agent-runtime tests memory.recall is answered on the agent bus (auxBus.onRequest), not fake.setRpcHandler: reply_bench.test.ts uses setRpcHandler, so its turns run without recall hits.
- schema/v1/aux-api.json bus memory.recall does not list the new optional params (queries, sources, max_capsules, date_hint) nor the hit fields (source, importance, confidence); a schema owner should add them.
