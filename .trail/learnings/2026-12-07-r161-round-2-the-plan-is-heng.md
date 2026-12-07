---
title: "R161 round 2: the plan is a general guideline, planQuality refuses nothing"
author: Heng
date: 2026-12-07
branch: v1013-r161
id: l-5831e9ae
scope: repo
status: active
replaces: l-37d63949
src: agent
touches:
  - "aux/packages/mission/src/plan/turn.ts#planQuality"
  - "aux/packages/mission/src/plan/plan_words.ts#formatPlanDetail"
  - "aux/packages/mission/src/runner/run.ts#stepTurnText"
  - aux/packages/agent-runtime/src/default_rules.ts
---

Decided (Cheng 7 Dec: planning 'too restrictive and may not be correct ... caused the agent to fail ... only a more general guideline'): a plan step is what to achieve, never how. turn.ts planQuality now returns undefined always (no repair turn for detail, inputs, ways, done_when, several actions, a fitting skill not named, names or duration; the R140 checks and the R158 lessonIssues were deleted). Real errors still fail at read time (parsePlanReply: no steps, unknown app, no machine, a named skill that does not exist). A way_hint whose inputs do not fit the skill (inputMisfit) is DROPPED in parseStepExtras (agent decides), not refused. Prompt: PLAN_SHAPE lists way_hint and done_when as optional, done_when = one loose sentence the agent judges; skillRuleLines says do not choose the way/command/inputs; lessons and the rerun line are guidance only; repairPrompt adds 'Do not add detail' and drops the lessons. Kept from round 1 (still true): plan_words.ts shows one line per step 'Step n: words (skill: name)' (full R147 blocks only with {full:true}; Mission page keeps them in a closed Details); R160 rule 5 in default_rules.ts for every agent (unedited 4-rule rules.md upgraded) and the runner step prompt lists the app's working skills (StepPort.appSkills, skillPromptLines). R148b (approved plan stays in chat) unchanged. Ruled out: keeping the R158 'way that failed' refusal as a softer check: it is the same prescription. Watch out: done_when defaults to the instruction, and the runner's step check (R159) must judge it loosely; with no way_hint the runner goes straight to the agent turn, whose prompt lists the skills, so R160 is what makes skills get used.
