---
title: "R112d once steps: skill, direct way, agent, then confirm done-when; unconfirmed pauses and asks"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_3193063f
cost: { minutes: 15, tokens: 269925 }
id: l-31cdff6f
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/index.ts
  - aux/packages/mission/src/runner/progress.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/runner/steps.test.ts
  - aux/packages/mission/src/runner/steps.ts
  - aux/packages/mission/src/plan/abilities.test.ts
  - aux/packages/mission/src/plan/abilities.ts
  - aux/packages/mission/src/runner/types.ts
  - aux/packages/mission/src/plan/fanout.ts
  - aux/packages/aux-node/src/missions.ts
---

DECIDED: runner/steps.ts (specsOf, StepPort, confirmDoneWhen, replyOf, pausedQuestion) + run.ts #runSteps/#tryStep/#pause. When MissionRunnerOptions.steps is set, the task has a pane and its body carries steps_meta (R112c fan-out), #runMission runs the once steps one by one instead of one agent turn. Per step, in order: way_hint skill via StepPort.runSkill (LearnService.replay as agent, with the step's inputs; D94-D97 goal check and the skill's own direct way are inside it), StepPort.direct for hint 'direct' (not wired on the node yet: no app-level direct way exists, direct.ts is per skill), then one agent turn on the page with the step's goal and done_when (stepTurnText). After each try the done_when is checked against StepPort.look (LearnService.look: role+name lines with [on]/[off], passwords left out); a skill whose replay SAW its own end state (ReplayResult.confirmed) also confirms. Confirmed: next step. Not confirmed after the agent: the task PAUSES (run.asking), ONE task.progress carries the plain question (which step, what was tried, what the page shows, Retry / Skip / Stop) and nothing else runs. The owner's chat reply arrives as task.steer; MissionRunner.steer routes it to the pause (replyOf) instead of the agent. Retry runs the step again, Skip keeps it as skipped and goes on, Stop ends the task blocked (owner_stopped). No answer in pauseWaitMs (30 min) ends it blocked (step_unconfirmed) with run.capStep = {step, steps}, so the R87 Continue still works from that step. Each step's result {step, way, tried, confirmed, evidence, skipped} is kept in the result blob as step_results for the report card. A watch step (R112e) and what follows it still go to the agent as one turn with resume_from_step. The R112b review fix: plan/abilities.ts collectAppAbilities feeds missionPlan({appAbilities}); missions.ts planDeps.appAbilities asks every online machine for each mission app (overlordAskSkills: the main machine from nodeLearnSkillCard / LearnService.skillCard, another machine through the optional ctx.minionSkills), keeps only skills whose test status is working, 4 s timeout per machine, a failing machine adds no card. RULED OUT: a new mission state 'paused' (store/states.ts has none and is not in this card's files: paused here means the task waits for the owner, as the R73 approval wait does, and the mission stays running); a done-when check by model (the default is words: names, numbers, ON/OFF and plain words must be on the page, a smarter check can replace it through StepPort.confirm); page buttons for Retry/Skip/Stop (chat does it). WATCH OUT: (1) nothing yet lets the overlord ask ANOTHER machine for its skills: that needs a terminal.run/terminal.out command handled in wire_ui_minion.ts and wire_ui_overlord.ts (not in this card's files), so until ctx.minionSkills is set only the main machine's skills reach the planner; (2) a mission in state blocked or running shows no Skip button: Skip exists only as the chat word on a paused step, after the pause timeout use Continue; (3) the default done-when check is strict about names and states and loose about plain words, so a done-when with no name or number in it (e.g. 'one aircraft is selected and its details show') needs 60 percent of its plain words on the page. Unproven live (no access to effibit01).
