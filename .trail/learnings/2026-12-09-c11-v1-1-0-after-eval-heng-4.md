---
title: C11 v1.1.0 after eval report and raised floors
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_78b02a16
id: l-c8509e3d
scope: repo
status: active
replaces: l-e2bca282
src: agent
touches:
  - docs/research/2026-12-v1.1.0-memory-eval.md
  - aux/packages/agent-runtime/src/reply_bench.test.ts
  - aux/packages/memory/src/evalset/floors.json
---

decided: Ran ryzen-test.sh at C2 baseline 7200268e3c (log /tmp/ryzen-test-7200268e3c-689752.log), v1.1.0 head 68ac03b739 (log /tmp/ryzen-test-68ac03b739-689135.log), and busy-run addition 6a446b86df (log /tmp/ryzen-test-6a446b86df-696658.log). Added busy-run measurement to aux/packages/agent-runtime/src/reply_bench.test.ts (10 waiting jobs, BackgroundRuntime running with bg.stop on turn_start, reply_busy_total_p95=14.0 vs quiet 31.0, all 10 jobs done after turns). Raised eval floors in aux/packages/memory/src/evalset/floors.json (eval.recall_at5=0.7619, eval.mrr=0.703, eval.stale_first_max=0.00, eval.injected_tokens_max=75) and added m3, background, and m13 sections. Lowered reply_bench ceilings by observed improvement while keeping +20ms noise margin (reply_pre_p95_ms_max 31.0->27.0, reply_total_p95_ms_max 51.0->49.0, turn_cpu_ms_max 42.52->40.52). Recorded missed keyword-mode p95_ms target (8.71ms vs 5.64ms +20%) without raising ceiling (kept 25.64ms). Paired M3 before/after same-set (50-case eval.test.ts vs 54-case recall_query.test.ts). Reuse: none (report over C2 runner). ruled out: Setting eval.recall_at5=0.762 (rounded 3-decimal MEMEVAL display) because exact value is 32/42 = 0.7619047619047619; mixing 50-case and 54-case numbers in one M3 delta cell. watch out: Vendored MiniLM model is not present in Ryzen CI archive so minilm test skips; C2 base commit 6c939030 predates eval.test.ts so baseline runs on 7200268e.
