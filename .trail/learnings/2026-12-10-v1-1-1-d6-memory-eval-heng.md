---
title: "v1.1.1 D6 memory eval floors (abstain, M7-M9)"
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_d735e028
id: l-0f302fdd
scope: repo
status: active
src: agent
touches:
  - aux/packages/memory/src/evalset/floors.json
---

Decided: compared v1.1.0 release 9f7c4e52 (Ryzen run 9f7c4e5202-127415) vs v1.1.1 head 0f7cb0da (Ryzen run 0f7cb0da4f-127118) across memory, agent-runtime, and aux-node. Raised eval.recall_at5 (0.7619->0.7857), eval.mrr (0.703->0.773), eval.abstain (0.50->0.875), m3.recall_at5 (0.978->1.000), m3.mrr (0.915->0.977), m3.abstain (0.500->0.833), and added m7/m8/m9 sections in aux/packages/memory/src/evalset/floors.json. Lowered ceilings eval.injected_tokens_max (75->23) and m3.injected_tokens_p95_max (136->70). Watch out: eval.test.ts compares unrounded report.recall_at5 (33/42=0.785714) and report.mrr against floors.json, so setting 0.786 or 0.774 would fail the >= check; use 0.7857 and 0.773. Also reply_total_p95 hit 74.0 ms under concurrent Ryzen load (> 49.0 ms ceiling), so the 49.0 ms ceiling was kept and reported as missed, never raised.
