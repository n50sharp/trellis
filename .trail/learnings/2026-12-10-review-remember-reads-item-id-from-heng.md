---
title: Review remember reads item id from registry details.data
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_ade10b56
cost: { minutes: 10, tokens: 89263 }
id: l-2d6ddbd4
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/background/jobs.ts
  - aux/packages/tools/src/registry.ts
  - aux/packages/agent-runtime/src/save_check.test.ts
  - aux/packages/agent-runtime/src/bus-tools.ts
  - aux/packages/memory/src/recall.ts
  - aux/packages/aux-node/src/memory.ts
  - aux/packages/memory/src/recall_abstain.test.ts
---

Decided: reviewTools (agent-runtime/src/background/jobs.ts) reads remember's item id from r.details.data.item_id, because tools/src/registry.ts capResult wraps every tool's own details as {tool, isError, data}; reading r.details.item_id was always undefined, so checkReviewSave never ran in the live path. reviewTools is exported so save_check.test.ts can drive the real registry (createDefaultRegistry + busTools) against a fake bus. Ruled out: a fake tool returning details:{item_id} directly - it bypasses the wrapper and hid the bug. Watch out: any code reading a ToolSpec's details off an AgentTool result (toAgentTools/execute) must look under details.data, as loop.ts does.
Decided: memory.save_check_facts (aux-node/src/memory.ts saveCheckFacts) calls registry.recall with abstain:false, a new opt-out on RecallQuery (memory/src/recall.ts) that skips D4's min_rel / min_idf_cov floor. Why: after D4 merged, the older value an update replaces (and the near match a junk model answer should be judged against) was dropped by the floor, so the save check said 'nothing similar is stored' and memory_m7.test.ts failed (update 12 supersedes 1; junk answer). The save check judges every candidate itself (its own similarity floor in agent-runtime/src/background/save_check.ts), so the answer floor does not belong there. Ruled out: a second hand-made candidate scan in aux-node (a second copy of recall's ranking, owner reuse rule). Watch out: abstain defaults to true; never pass abstain:false on a path whose hits go into a reply or the prompt; recall.ts was outside the D2 card's owns and was changed on the orchestrator's instruction.
