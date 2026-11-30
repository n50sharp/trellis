---
title: Goal check ends missions by itself when nothing is left for the owner
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_57f246b3
cost: { minutes: 7, tokens: 128896 }
id: l-f198fead
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/trust/audit.ts
  - aux/packages/mission/src/trust/audit_v0111.test.ts
  - aux/packages/mission/static/audit-tab.mjs
  - aux/packages/mission/static/audit-tab.test.mjs
  - aux/packages/mission/src/judge/confirm.ts
  - aux/packages/mission/src/judge/index.ts
  - aux/packages/mission/src/judge/judge.test.ts
  - aux/packages/mission/src/judge/turn.ts
  - aux/packages/aux-node/src/missions.test.ts
---

Decided (D45/D48, Cheng 30 Nov): a mission with 0 success goals, or whose judgement rows are all met, ends done with no owner Confirm. judgeMission (mission/src/judge/turn.ts) skips the model turn for 0 criteria and records a judgement with criteria [] ; after a parsed all-met reply it calls finishByItself, which appends mission_goal_confirmed {by: overlord, note 'all goals met' or 'no success goals', outcome done} then transitions judging->done by overlord. GoalJudge.open still demands human:<login>; owner confirm/override are unchanged, and GoalJudge.finishByItself(mission_id) is the separate internal path (used for stuck missions). outcomeOf now gives done for 0 rows (was failed: Testrun 5). GET /mission/api/<id>/judgement (handleJudgeHttp, GoalJudge.view) gives {judgement_id, rows, outcome, state, waiting_for_owner}; 404 when no judgement. Audit: mission_goal_judgement and mission_goal_confirmed are orders, mission_goal_overridden is an override; trust/audit.ts goalSummary writes the plain words and static/audit-tab.mjs goalRowWords keeps them whatever the server says. Stuck missions: aux-node/src/missions.ts sweepStuckJudging runs ONCE after the first poll (the ledger replay fills the judgement book first) and ends judging missions whose latest judgement is all met or empty. Ruled out: sweeping on every poll (races a judge turn that has just appended its judgement and is about to end the mission itself, which would double the confirmed event); changing runJudge to run without an agent for 0 criteria (existing missions.test.ts watch tests rely on 'no runTurn means the mission stays judging'). Watch out: judgeMission now returns state 'done' as well as 'judged'; a caller that only checks 'judged' misses auto-ended missions. A judgement that already has an outcome in the book is never ended again (finishByItself returns none).
