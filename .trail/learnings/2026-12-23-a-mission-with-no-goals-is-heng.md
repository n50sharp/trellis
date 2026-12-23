---
title: "A mission with no goals is reported as not checked, never as met"
author: Heng
date: 2026-12-23
branch: sf/trellis-harness/t_f79103f2
cost: { minutes: 1, tokens: 1647 }
id: l-6177c715
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/kanban/report.ts
  - aux/packages/aux-node/src/overlord_judge.ts
  - aux/packages/mission/static/kanban.mjs
  - aux/packages/aux-node/src/judge_auto.test.ts
---

## Decided
Never report 'Objective met' for a mission without goals, because no judge compared the result with anything; the words say so and name each card or step left open (aux/packages/mission/src/kanban/report.ts:154 unjudgedVerdict, :143 openSteps; picked in aux/packages/aux-node/src/overlord_judge.ts:396). Keep the old words for goals all judged met and for owner confirmed, even with an unchecked card: the owner's card said 'all goals judged met: as today'. Change words only, so met keeps its meaning for aux/packages/mission/static/kanban.mjs:172 (a CSS class).
Read everything the words need from this node's own ledger, so a restart gives the same words: goal confirm note 'no success goals' (overlord_judge.ts:549), card review report then accepted (noteCard, :340), resume_of on task_assigned (:523).

## Tried and ruled out
Matching the card lane's chat line 'accepted but not fully checked': judging the card again with acceptCard from its review report also catches take-it-as-it-is and an honest no.
Listing every step result of the run: a Continue's task repeats step numbers of the task it took over, so an old unconfirmed step would be named although it later passed (openInRun, :357).

## Watch out
The no-goals test is the exact note written by judge/turn.ts finishByItself. Rewording that note silently brings 'Objective met.' back; aux/packages/aux-node/src/judge_auto.test.ts covers it through the real finishByItself.
