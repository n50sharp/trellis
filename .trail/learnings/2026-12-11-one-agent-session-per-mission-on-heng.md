---
title: "One agent session per mission on a machine, with the plan riding the step turns"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_eb2a9a5a
cost: { minutes: 25, tokens: 302416 }
id: l-da297b30
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/mission_session.ts
  - aux/packages/mission/src/runner/r148_verbose_steps.test.ts
  - aux/packages/mission/src/runner/r161_step_skills.test.ts
  - aux/packages/mission/src/runner/r205a_one_session.test.ts
  - aux/packages/mission/src/runner/run.test.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/runner/run_stuck.test.ts
  - aux/packages/mission/src/runner/steps.test.ts
  - aux/packages/fleet/src/minion/intake.ts
  - aux/packages/fleet/src/minion/intake_r205a.test.ts
---

Decided: every task of a mission runs in session mission:<mission_id> (fleet minion/intake.ts TaskRunner.missionSessionId, default of the new sessionFor option; plain tasks keep a fresh uuid). TaskRunner queues per lane: agent+session for a mission task (two missions run at once on one machine, two tasks of one mission one after the other), agent for any other task (one at a time, as before). mission/runner/mission_session.ts MissionSession: one turn at a time on the R181 chat queue (assist/turn_queue.ts) keyed by the session id; brief() and note() ride the NEXT turn (preface()). run.ts #runSteps sets the run's brief (objective, mode, the whole step list with done-when, app/pane, fixed rules) as a function, built when it rides the run's first AGENT step turn (a skill/direct step sends nothing); stepTurnText says 'Now do step N of M', keeps 'Do ONLY this step now: <text>', and adds planStatusLines (<= 15 lines). Runner notes (a step's check, the owner's skip/change/worked/goto/retry) ride the next turn. Step, watch-read and one-turn mission turns go through MissionSession.step; the lock covers #stepTurn's race, so the idle cut-off and the owner's Stop still free it before the cancelled turn comes back (as before). Tried and ruled out: the brief as its own agent turn (design 2.1 'short reply ready'): one model call more per run (R200 speed) and it changes the turn count about 30 runner tests pin (r183 expects 2 turns for 2 steps). Status rows that repeat each step's text: every step's words were in every prompt, and fakes that find the step by its words (r195, run_stuck) picked the wrong one; rows name the step by number only, as the design shows. Watch out: a test fake must find the step being done by its 'Do ONLY this step now:' line (the first step turn's brief lists every step). The brief and notes never carry a changed step's old text (r197 'the old text never runs'). With two missions running at once, missionOfAgent / currentMission / notePaneUse pick the agent's latest running run: pane claims per mission are r205d. MissionRunner.steer() is unchanged here (r205b moves owner words to MissionSession.steer/talk; talk needs a talkTurn port that r205b wires).
Decided: the mission session id (mission:<mission_id>) lives in aux-sdk (src/mission_session_id.ts missionSessionId, exported from aux-sdk index.ts); fleet minion/intake.ts TaskRunner.missionSessionId and mission runner/mission_session.ts both call it. Tried and ruled out: mission_session.ts importing { minion } from @trellis/fleet as a VALUE to call minion.TaskRunner.missionSessionId: it makes fleet load by name at runtime, and fleet imports other packages by relative path (fleet/src/minion/update.ts, fleet/src/changes/intake.ts), which breaks the installed bundle; the merge check (check-linked-imports.sh, LINKED_IMPORTS_BAD) refused it. Watch out: in non-test mission code import fleet only with 'import type'; a value shared by fleet and mission goes in aux-sdk. aux-sdk's own test script runs only src/index.test.ts, so mission_session_id.test.ts is not in its package run (the mission and fleet R205-A tests cover the id).
