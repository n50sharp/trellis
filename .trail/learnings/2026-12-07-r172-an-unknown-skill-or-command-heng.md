---
title: "R172: an unknown skill or command name in a step hint drops the hint, never refuses the plan"
author: Heng
date: 2026-12-07
branch: v1016-r172
id: l-fdb7785c
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/command_step.test.ts
  - aux/packages/mission/src/plan/owner_change.ts
  - aux/packages/mission/src/plan/r143_way_hint.test.ts
  - aux/packages/mission/src/plan/r161_short_plan.test.ts
  - aux/packages/mission/src/plan/steps.test.ts
  - aux/packages/mission/src/plan/turn.ts
---

Decided: parseStepExtras (aux/packages/mission/src/plan/turn.ts) used to return 'way_hint skill ... is not a working skill of this app' and commandStep 'way_hint command ... is not a command of this app', so one invented name (Ryzen Changi run: 'Go to a place', echoing the owner change 'use Go to Singapore Changi Airport') refused the whole plan. Now an unlisted skill name returns the step without way_hint, and commandStep returns UNKNOWN_HINT (same result) for an unlisted command; the agent picks from the app's working skills at run time (as R161 does for misfit inputs). Still refused (real structure): way_hint of no readable form, non-text inputs of a KNOWN skill, a watch on a command that changes something. ownerChangeLines (owner_change.ts) now tells the planner an owner change is the owner's words, not a skill name unless it matches a listed skill exactly. Ruled out: a repair turn for unknown names (a refusal costs the whole mission). Watch out: plainPlanFailure still maps the old two reasons (kept for old events); R170 namedByOwner/applyOwnerChanges untouched. Tests: r172_unknown_hint.test.ts; r143/r161/command_step/steps tests now expect the dropped hint.
