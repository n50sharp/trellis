---
title: "C2 memory evalset, runner, and reply_bench baseline"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_64d0ac5b
id: l-b7cc00ec
scope: repo
status: active
replaces: l-601da91e
src: agent
touches:
  - aux/packages/memory/src/eval.ts
  - aux/packages/memory/src/eval.test.ts
  - aux/packages/memory/src/evalset/floors.json
  - aux/packages/agent-runtime/src/reply_bench.test.ts
---

decided: Built M6 evalset (176-event fixture.jsonl over 60 chats / 3 weeks / 3 agents / 6 day capsules, 50 cases across 8 abilities), runEval in aux/packages/memory/src/eval.ts, and 30-turn reply_bench.test.ts in aux/packages/agent-runtime/src/reply_bench.test.ts using startFakeCoreAndUpstream + ProviderRegistry. In eval.test.ts, call configureEmbedder(db, 'minilm', { modelDir }) so parseMemoryEmbedderConfig receives embedder='minilm' when the vendored model is present on Ryzen. Reused mnemosyne core/recall_diagnostics.py (RecallDiagnostics) and core/recall_provenance.py (append_recall_provenance) -> eval.ts, and Kheira memory/src/bench.test.ts fixture projection style. ruled out: Editing aux/packages/agent-runtime/package.json or aux/packages/memory/src/index.ts (outside owns:); reply_bench.test.ts imports eval.ts directly by relative path instead. watch out: Baseline keyword-mode temporal recall@5 is 0.000 because recall() defaults sources to ['item']; floors.json locks baseline floors (recall_at5=0.76, mrr=0.70, abstain=0.50, injected_tokens_max=95 = baseline 75 + 20) and reply ceilings (before + max(5%, 20ms): reply_pre_p95=31.0, reply_total_p95=51.0, turn_cpu_ms=42.52).
