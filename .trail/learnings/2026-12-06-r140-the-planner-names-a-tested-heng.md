---
title: "R140: the planner names a tested skill for every step and checks its own plan in code"
author: Heng
date: 2026-12-06
branch: v1011-changi
id: l-1ec124e8
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/wire_learn_stepsave.test.ts
  - aux/packages/mission/src/assist/approvals.ts
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/plan/abilities.test.ts
  - aux/packages/mission/src/plan/abilities.ts
  - aux/packages/mission/src/plan/command_step.test.ts
  - aux/packages/mission/src/plan/parse.ts
  - aux/packages/mission/src/plan/rerun.test.ts
  - aux/packages/mission/src/plan/steps.test.ts
---

Decided: plan/turn.ts planQuality is the planner's self-check (code, not prompt words): per step one action (stepActions: an action verb first, then each one after and/then/comma/sentence end; a command's own pick is not a second action), a listed skill when one fits (bestFits by name-word share; 'agent' passes only with 'May use: ...' or when nothing fits, and then must say what to do and how to check), every input of the chosen skill filled (missingInputs: identity args like icao24/callsign may come from an earlier answer), a done_when that shares a word with the skill's name/goal/answer fields/inputs (doneWhenFits); for the plan: the objective's duration has a watch step that long, its capitalised names appear somewhere in the plan, and a watched mission (watchedMission: 'attached', 'show the steps'... in the mission's words, or ctx.watched) has a step that changes what the app shows. planMission gives a valid but thin first plan the ONE repair turn and keeps the first plan when the repair answer is unusable; a second thin plan is taken as it is (never fail a mission over detail). All checks are skipped for apps with no listed skills, so plans for apps without skills behave as before. Decided: the planner's card says per skill how it works (learn/service.ts skillCard way: command/address/clicks) and an example per input, the whole goal to 300 chars (was cut to 160 for commands), and the machine's name. Only skills whose test passed are given (kept abilities.ts's working-only filter: a sibling fix on v1011-canvas tightens it; offering untested ones was tried and reverted). Decided: assist/approvals.ts formatPlanSummary says per step 'using the skill "X"' / 'using the app command "X"' (with its first two given values, never @field) or "Kheira's agent works it out (no tested skill yet)", and machines by name (aux-node missions.ts keeps nodeNames from fleet.status reads). Ruled out: a model-judged plan review (slow, and the rules are checkable). Reuse: nothing in Hermes Agent or pi plans against an app's skill list; reused Kheira's own fitWords-style word matching from runner/steps.ts. Watch out: skillFits is word-based; a step that names a skill's words but means something else gets one repair turn at most.
