---
title: "C2 memory evalset, runner, and reply_bench baseline"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_64d0ac5b
id: l-601da91e
scope: repo
status: active
src: agent
touches:
  - aux/packages/memory/src/eval.ts
  - aux/packages/agent-runtime/src/reply_bench.test.ts
  - aux/packages/agent-runtime/package.json
  - aux/packages/memory/src/index.ts
---

decided: Built M6 evalset (176-event fixture.jsonl over 60 chats / 3 weeks / 3 agents / 6 day capsules, 50 cases across 8 abilities), runEval in aux/packages/memory/src/eval.ts, and 30-turn reply_bench.test.ts in aux/packages/agent-runtime/src/reply_bench.test.ts using startFakeCoreAndUpstream + ProviderRegistry. Reused mnemosyne core/recall_diagnostics.py (RecallDiagnostics per-tier hit/empty counters) and core/recall_provenance.py (append_recall_provenance query -> returned ids) -> eval.ts, and Kheira memory/src/bench.test.ts fixture projection style. Searched hermes-agent/{tools,agent,hermes_cli} (memory_tool.py etc.) and pi dist (no recall hits); rejected hermes-agent memory_tool.py as it targets Hermes store rather than NodeDb/Projector.
ruled out: Editing aux/packages/agent-runtime/package.json or aux/packages/memory/src/index.ts (outside owns:); reply_bench.test.ts imports eval.ts directly by relative path instead.
watch out: Baseline keyword-mode temporal recall@5 is 0.000 because recall() defaults sources to ['item']; floors.json locks baseline floors (recall_at5=0.76, mrr=0.70, abstain=0.50) and reply ceilings (before + max(5%, 20ms): reply_pre_p95=31.0, reply_total_p95=51.0, turn_cpu_ms=42.52).
