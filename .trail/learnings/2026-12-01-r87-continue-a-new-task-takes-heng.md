---
title: "R87 Continue: a new task takes over from the blocked one"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_0f48e196
cost: { minutes: 10, tokens: 208915 }
id: l-1229de3a
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/web/routes.ts
  - aux/packages/mission/src/web/types.ts
  - aux/packages/mission/src/plan/resume.test.ts
  - aux/packages/mission/src/plan/resume.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/aux-node/src/r87_resume.test.ts
  - aux/packages/mission/src/plan/fanout.ts
  - aux/packages/mission/src/runner/cap_text.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/mission/src/plan/work.ts
---

Decided: Continue creates ONE NEW E31 task on the same machine (plan/resume.ts continueBlocked: body = old body + resume_from_step + resume_of, key <mission>/resume/<old task>/<step>/<nonce>) instead of re-issuing the blocked task, because a re-issue (task_assigned op assign) cannot change the body and the minion would restart at step 1. The runner (runner/run.ts missionResumeStep, missionStepCount, turnTextFor) counts the wall for the steps LEFT and says 'Steps 1..N-1 are done; continue from step N'; numbering of the owner's list is unchanged so 'Step N:' progress notes stay true. Ruled out: deleting the old task's mission_task_states row (fan-out plan steps still point at the old task id, so it would count as planned forever and the mission would never reach judging) - missions.ts markTakenOver sets final=1 on the blocked row instead; it runs at Continue and again when applyEvent sees the new task_assigned with resume_of, so a ledger replay after restart stays right. Watch out: the old kanban card stays in Needs you (the projection is not changed here); mission view 'block' is built in missions.ts blockFor from task_blocked events (blockInfo map: plain line, step, steps) + R73 runApprovals.pending / a 'Waiting for the owner's approval' task progress line; capability_gap counts as kind approval, a blocked mission with no blocked task (machine offline) is kind error with nothing to continue. Continue and Stop both answer 409 for an approval block and 401 with no Trellis-Login (web/routes.ts blockMatch).
