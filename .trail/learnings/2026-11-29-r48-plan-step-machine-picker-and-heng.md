---
title: "R48: plan step machine picker and named-machine planner post-check"
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_fafd2e42
id: l-4edb933a
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/parse.ts
  - aux/packages/mission/src/plan/plan.test.ts
  - aux/packages/mission/src/plan/turn.ts
  - aux/packages/mission/src/web/static-page.test.ts
  - aux/packages/mission/static/mission.mjs
---

Decided: replaced the raw assignee text input in mission.mjs (via static/plan-steps.mjs) with a <select> listing 'Any machine that can' (capability:<step_cap_or_web>) plus online machines by plain name from GET /mission/api/machines enriched with Team page names from GET /mission/api/team, and a disabled '<name> (offline)' option when a step is already on an offline machine. Changing the picker on a planned mission saves via PUT /mission/api/<id>/plan with the existing revision check. In plan/parse.ts (onlineMinions), extracted optional MinionInfo.name from name, host, or host:<hostname> capability (omitted when absent so existing deepEqual tests stay valid). In plan/turn.ts, planningPrompt includes machine names and instructs the planner to assign steps to a named online machine, and applyNamedMachine() moves steps onto the named machine when exactly one online machine is named in objective/sub_objectives, unless it lacks the required capability or desktop app (recorded via onPlanGap). Watch out: aux/packages/mission/src/web/static-page.test.ts imports static/mission.test.mjs so node --test src/**/*.test.ts runs the static picker unit tests.
