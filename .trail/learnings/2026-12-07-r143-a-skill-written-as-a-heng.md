---
title: "R143: a skill written as a JSON string is the skill it holds; a refused plan says which step and why"
author: Heng
date: 2026-12-07
branch: v1012-plan
id: l-e7a3d308
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/plan/command_step.ts#hintValue"
  - "aux/packages/mission/src/plan/turn.ts#keepFirstSkills"
  - "aux/packages/mission/src/plan/turn.ts#plainPlanFailure"
  - "aux/packages/mission/src/runner/steps.ts#specsOf"
---

Decided: every reader of a step's way_hint goes through hintValue (plan/command_step.ts): a string holding {"skill","inputs"} (also escaped twice) is parsed to that object, " Agent " reads as "agent". commandOf, parseStepExtras (turn.ts) and wayOf/specsOf (runner/steps.ts) all call it, so a plan stored before the fix still runs its skills. Root cause: PLAN_SHAPE showed way_hint quoted ("way_hint":"direct|agent|{\"skill\"...}"), so the planner copied it as a string in 3 of 3 Changi runs and parseStepExtras refused the plan. PLAN_SHAPE now shows way_hint as an object plus WAY_HINT_FORM; watch out: never show a JSON field quoted in an answer shape again, the model copies the quotes. Repair: when the first answer was refused, keepFirstSkills gives a repaired step with no skill (direct/agent/none) the first answer's skill for the same instruction (or same position when the step counts match), only if it passes parseStepExtras; the repair prompt also says keep skills and machines (+pinLines). A failed plan now keeps the technical reason as plan_reason on the mission_updated event and logs one JSON line on stderr (PlanTurnDeps.log); plainPlanFailure names the step and the problem via stepProblem. Ruled out: making the runner alone parse strings (the plan was refused before it ever reached the runner).
