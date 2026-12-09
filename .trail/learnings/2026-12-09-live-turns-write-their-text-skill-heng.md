---
title: "Live turns write their text skill runs with the turn_outcome, and tools read the turn's model from ToolContext.model"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_4fecc621
cost: { minutes: 13, tokens: 120995 }
id: l-d0b02325
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/run_skill_model.test.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/loop_skill_runs.test.ts
  - aux/packages/tools/src/registry.ts
  - aux/packages/tools/src/run_skill_runs.test.ts
---

Decided: agent-runtime/src/loop.ts recordOutcome appends ...textSkillRuns(payload, {model: turn.effectiveModel.id}) (C13 outcome.ts) as kind skill_run in the SAME core.ledgerAppend call as turn_outcome, on the setImmediate tick after turn_end, never awaited (a failed append is only logged, as before). The model is the one the turn ended on (after a fallback, the new one). tools/src/registry.ts ToolContext gets an optional model; the toolCtx in loop.ts getOrCreateSession sets it as a getter on entry.activeTurn.effectiveModel.id, so tools/src/run_skill.ts runMetaOf (unchanged) sends it; Registry.toAgentTools spreads ctx per call, so the getter is read at each tool call and sees a mid-turn fallback. To make the getter safe, 'let entry!: SessionEntry' moved above toolCtx (it was declared after toAgentTools; a getter read before its line would throw a TDZ ReferenceError). Reuse: Hermes tools/skill_usage.py bump_use (one record per use, best effort) for the shape of the write; pi's AgentTool.execute has no context to carry a model, so nothing there fits. Ruled out: keeping a copy of the model in toolCtxState (two places to keep in sync: turn start and the fallback in the retry loop); a second ledgerAppend for skill_run (two writes per turn, and the outcome and its runs could split). Watch out: (1) the C4 test that turn_outcome is the turn's last ledger record still holds only because its turns use no skill; skill_run now comes after turn_outcome in the same batch. (2) Outside a turn (the post-turn review via session.toolCtx) model is undefined, so runMetaOf leaves it out. (3) In a tools test, run_skill called three times with the same args in one session is refused by the registry loop guard: vary pane_id (run_skill_model.test.ts). (4) Delegate children build their own ctx: check delegate.ts if a child's run_skill must carry the model too.
