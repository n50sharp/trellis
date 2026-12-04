---
title: R112a planner works back from the result into steps with done-when
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_e91a9b8b
cost: { minutes: 2, tokens: 72986 }
id: l-1ee90db8
scope: repo
status: active
src: agent
---

DECIDED: PlanStep (plan/turn.ts) gained optional goal, done_when, kind (once|watch), every_s, for_min, way_hint (WayHint = 'direct' | 'agent' | {skill, inputs}). parsePlanReply -> parseStepExtras fills defaults so old plans still parse: kind once, goal and done_when = the instruction, every_s/for_min/way_hint left off. A watch step defaults every_s to 30 and REQUIRES for_min (refused with a plain per-step message so the one repair turn can fix it); every_s/for_min on a once step are dropped, not an error. The planner learns app abilities from data, never from a name: PlanContext.app_abilities (AppAbilities: app, node_id, skills[{name,inputs,goal}], features[]) is filled by the optional PlanToolDeps.appAbilities callback in missionPlan (parse.ts); a throwing callback gives [] so planning never stops. planningPrompt lists them per app on its machine, tells the planner to work backwards from the result, put place/target/duration/result in the steps, and shares one PLAN_SHAPE string with repairPrompt. A skill way_hint is checked against the app's listed skills only when some are listed for that app. RULED OUT: making the new fields required on PlanStep (planEdit in fanout.ts and the web PlanStep type in web/types.ts build steps without them); hard-coding any app (the Changi test uses a fake app card). WATCH OUT: not in owns and unchanged: nothing yet passes appAbilities (wire it from the learned-skills store where the planner is built), the mission store and web/types.ts PlanStep may drop the new fields on save/show, and the runner does not yet read done_when/kind/every_s (R112b+). way_hint is only a hint: the runner order is skill, direct way, agent on the page.
