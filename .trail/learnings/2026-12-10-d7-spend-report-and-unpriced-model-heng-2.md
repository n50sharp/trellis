---
title: D7 spend report and unpriced model rates
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_4db82373
id: l-cf12c30b
scope: repo
status: active
replaces: l-ef9f3770
src: agent
touches:
  - aux/packages/aux-node/src/spend.test.ts
  - aux/packages/aux-node/src/spend.ts
---

decided: aux-node/src/config.ts ModelCost fields are optional so missing catalog rates stay absent (not 0), while keeping cost as an object so unowned agent-runtime/src/types.ts toPiModel does not crash on entry.cost.input. agent-runtime/src/usage.ts computeCallUsage sets unpriced: true and omits cost when no rate is present; addTurnUsage skips undefined cost. aux-node/src/spend.ts aggregates usage events from core.ledgerRead (falling back to bg_job_run only when no usage event in the window carries that job_id, since background/runtime.ts emits both per-call usage with job_id and a bg_job_run summary) plus outcomes from node.db (by mission), formatting unpriced totals as '$x + N unpriced calls'. spend.report is registered in BUS_EXTENSION_METHODS (agents.ts) and wired into both handlers and busHandlers in wire_services.ts so both trellis spend CLI and agent bus callers work. ruled out: making ModelSpec.cost itself undefined (would break toPiModel in unowned types.ts); summing both usage(job_id) and bg_job_run(job_id) (double-counts background spend). watch out: cli/src/spend.ts cannot import from aux-node, so it keeps its own formatSpendCsv/formatSpendTable matching aux-node/src/spend.ts.
