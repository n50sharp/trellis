---
title: "A mission card is one agent turn and the runner, not the agent, decides its gates"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_a8b7443a
cost: { minutes: 26, tokens: 255587 }
id: l-6e8f648c
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/card_loop.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/runner/card_loop.test.ts
  - aux/packages/mission/src/runner/step_loop.ts
  - aux/packages/mission/src/runner/types.ts
  - aux/packages/mission/src/runner/r146_stop_and_page_steps.test.ts
---

## Decided
- body.card that validateCard accepts (and whose mission_id is the task's) runs through card_loop.ts runCard; anything else falls through to runSteps / turnTextFor unchanged. A card wins over steps_meta in the same body.
- Gates are checked with one port.look per report. parseCardReport keeps the agent's met only as claimed.
- A card with a result (done, or an honest failed) sends task.result with outcome review and a report field; the fields come from cardResultFields(run), a WeakMap in card_loop.ts, merged in MissionRunner.sender before the default outcome done. No fleet schema change: task.result takes extra fields and dispatch/consume.ts already accepts review.
- Only the first turn is recorded for learning: a card that needed the rework turn is not saved as a skill (same rule as the steps' extra try).

## Tried and ruled out
- Copying the fixed agent rules into card_loop.ts: fixedRuleLines is private in turn_text.ts, so fixedRules() takes them from turnTextFor's output after the empty Instruction line. If turnTextFor ever says something after the fixed rules, or renames that line, fix fixedRules() too.
- A new idle watcher for cards: watchedTurn reads its cut from s.o.stepIdleMs, so runCard passes it a state copy with card.limits.idle_s.

## Watch out
- A test whose fake agent never answers hangs the whole Ryzen mission run (420 s, no names printed) when the runner does not cut it. Give it a timed fallback (silent() in card_loop.test.ts).
- owner and judge gates are always unsure on the minion, so a REQUIRED one ends gate_unmet after the rework.
- Not done here: needs_info waiting for the owner (it ends task.blocked needs_info), owner questions on an unmet gate (all modes end gate_unmet), the per-card Apprentice ask (a card asks once at the start like any task without steps), the sensitive-action proof, soft_requests, watches in a card, and everything on the overlord (nothing sends cards or accepts a review result yet).
- stats.model_requests is counted as tool calls plus one per turn; the agent port reports no real request count.
