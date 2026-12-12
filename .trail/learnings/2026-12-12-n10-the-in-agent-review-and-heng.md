---
title: "N10: the in-agent review and curator are gone from the agent loop"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_37126beb
cost: { minutes: 8, tokens: 92450 }
id: l-e52d3d0c
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/background/runtime.test.ts
  - aux/packages/agent-runtime/src/loop.ts
---

Decided: AgentRuntimeOptions.inAgentLearning, AGENT_PROCESS_OPTIONS (background/mode.ts), AgentRuntime.startReview/runReviewFor/reviewIdle/startCurator/runCuratorNow and the 15-minute curator timer are deleted from loop.ts. Every real process already ran with inAgentLearning false, so a chat agent only appends its turn_outcome (review field = hand-off) and the background agent's review/curator jobs do the learning. review.ts stays (the background review job uses ReviewScheduler/runReview). Ruled out: keeping the option default off - it would still be a second path nobody runs. learning.test.ts is deleted: its review cases are covered by review.test.ts (reviewReason, scheduler, failing review) and background/runtime.test.ts (review job writes memory + skill, curation usage); its one case not covered elsewhere, '/skill-name counts one use in skills.usage.json' (loop.ts recordUse on slashSkill), moved to background/runtime.test.ts. Watch out: the first C18 test in background/runtime.test.ts now greps loop.ts/main.ts/mode.ts for the old names with bracketed regex letters so git grep of the old names stays empty; main.ts passes no options any more. The profile keys learning.review / min_tool_calls still feed buildTurnOutcome, learning.curator is read by the background job only.
