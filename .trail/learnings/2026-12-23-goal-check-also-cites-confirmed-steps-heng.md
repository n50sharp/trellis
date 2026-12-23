---
title: Goal check also cites confirmed steps and accepted cards
author: Heng
date: 2026-12-23
branch: sf/trellis-harness/t_f952b163
cost: { minutes: 29, tokens: 202886 }
id: l-fd60005e
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/judge_auto.test.ts
  - aux/packages/aux-node/src/overlord_judge.ts
  - aux/packages/mission/src/judge/index.ts
  - aux/packages/mission/src/judge/turn.ts
  - aux/packages/mission/src/judge/work_proof.ts
  - aux/packages/mission/src/judge/judge.test.ts
---

Decided (v1.4.7 nc6): the goal judge gets, beside findings, what the runner confirmed in the CURRENT run: aux/packages/mission/src/judge/work_proof.ts (stepProof, cardProof, capProof, PROOF_CAP=40), rendered by judgingPrompt in judge/turn.ts, gathered by workProof in aux/packages/aux-node/src/overlord_judge.ts. Why: a finding is never needed to finish a step, so since nc1 a run that went well could have nothing to cite and every goal turned unknown. Ids: step:<task_id>:<n>, card:<task_id>. 'Not fully checked' = step with doubt or lenient; card with a failed or unsure required gate, taken as is by the owner, or with no gate the runner met. Such a line is listed but never the only proof. A step the owner confirmed (by_owner) counts as checked. Skipped, unconfirmed and failed-report cards are not listed. standingSteps is shared with the end report, so a Continue replaces the same step numbers in both; change both meanings together. Watch out: findings are NOT filtered by run (findings/consume.ts findings() selects by mission_id), so an earlier run's finding can still be cited; only the step and card lines are per run. A new test fake for runTurn must answer only prompts containing 'You are the overlord judge': the planner uses the same turn when a mission is created, which made a first red run look right for the wrong reason. Not done: a mission left in judging with no judgement is still not judged again after a restart; no live mission run.
