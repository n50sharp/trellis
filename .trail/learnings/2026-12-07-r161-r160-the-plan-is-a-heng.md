---
title: "R161/R160: the plan is a short list of plain steps; agents use learned skills"
author: Heng
date: 2026-12-07
branch: v1013-r161
id: l-37d63949
scope: repo
status: active
replaces: l-01e4b14a
src: agent
touches:
  - "aux/packages/mission/src/plan/plan_words.ts#formatPlanDetail"
  - "aux/packages/mission/src/plan/turn.ts#planQuality"
  - "aux/packages/mission/src/runner/run.ts#stepTurnText"
  - aux/packages/agent-runtime/src/default_rules.ts
---

Decided (supersedes R147's 'every step in full' as the DEFAULT; R148b stays: approved plan keeps its whole text, trim() evicts non-plan cards first, panel decidedText writes the same text): plan_words.ts formatPlanDetail is SHORT by default: a head line 'Plan for X (n steps; agents use a learned skill when one fits):' then one line per step 'Step n: <words> (skill: <name>)' (planStepLine). The bracket is there only when way_hint is a learned skill or app command (command: prefix dropped); agent/direct/clean-up steps show none; the old planner marks 'No tested skill yet.' / 'May use: ...' are cut; a watch with no time in its words gets 'for N min'. The R147 blocks (Machine, Skill with inputs, Goal, Done when, Repeats) are still built: formatPlanDetail(p,{full:true}), planStepLines, and planStepDetail (steps_meta on the Mission page, now with a short 'line'; kanban.mjs shows the line and puts the rest in a closed <details>). Nothing in the chat card or mission chat asks for the full form. planQuality (R140) no longer refuses for detail: removed 'does N things' (merging open+wait, type+submit is wanted), done_when must fit the skill answer (doneWhenFits deleted) and 'agent step must say exactly what to do'. Kept: R158 journal lessons, a listed skill that fits left to agent (use skill if available), empty inputs, objective duration/names, watched mission has an on-screen step; unknown skill and input misfit are refused at parse (parseStepExtras). The repair text is now 'it needs a fix before it is shown:' (was 'not detailed enough'); planningPrompt has planStyleLines (short plan, merge, watch with duration) and the lenient skillRuleLines; PLAN_SHAPE no longer asks for goal and done_when is optional; goal/done_when default to the instruction on read. R160: default_rules.ts rule 5 'Use learned skills' is in every agent's system prompt (loadRules; aux-node injects it into every agent profile); an unedited 4-rule rules.md is read and rewritten as the 5-rule default, an edited one never touched. The runner's step prompt (run.ts stepTurnText) lists the app's working skills via StepPort.appSkills (wire_learn.ts nodeStepPort, skillPromptLines in runner/steps.ts) before the done-when line. Watch out: done_when absent = the instruction's words, so the step check (R159) must be lenient for such steps; the planner's name-coverage check still wants the app's name (God Eye View) in some step. Only the planned-step prompt lists skills; the whole-task turnTextFor (non-planned tasks) relies on rule 5 only.
