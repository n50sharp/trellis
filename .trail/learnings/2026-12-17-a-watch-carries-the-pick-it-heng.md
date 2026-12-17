---
title: "A watch carries the pick it follows, and an empty read does not end it"
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_f2031db7
cost: { minutes: 24, tokens: 346549 }
id: l-87ffafe7
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/command_step.test.ts
  - aux/packages/mission/src/runner/watch.test.ts
  - aux/packages/mission/src/plan/command_step.ts
  - aux/packages/mission/src/runner/steps.ts
  - aux/packages/mission/src/runner/watch_step.ts
  - aux/packages/mission/src/plan/turn.ts
  - aux/packages/mission/src/runner/step_loop.ts
  - aux/packages/mission/src/runner/step_check.ts
  - aux/packages/mission/src/runner/turn_text.ts
  - ".specify/memory/constitution.md"
---

## Decided
- Why the pick did not carry: it lived only in createCommandWay's per-pane memory (plan/command_step.ts), and watchTurnText named only the runner's own last target, which is unset at check 1. Now a confirmed step's StepResult has pick {name, ids}; step_check.ts followedPick gives it to later direct/watchCommand calls and to the watch prompt, and command_step.ts memoryFor drops any other thing's ids for that call. If the agent's answer names another aircraft first than the command picked, the agent's name wins and carries no ids (step_loop.ts pickOf).
- Why an empty answer could stop a watch: {points: []} came back readable:false, watch_step.ts counted it like an unreadable page, two misses asked watchPausedQuestion, and in Supervisor askPaused answers timeout = step_unconfirmed. Now an unreadable COMMAND read hands over to the agent's page read in the same check (for the rest of the watch), unreadable checks ask nothing, and WATCH_NO_READING_MS without a reading ends the step confirmed:false, ended 'unread', and the run goes on.
- leaving/taking off/departing in a find step's words is the owner's condition (movingRule): no on-ground (also taxiing), stopped or descending row; one re-read at 60 km; then StepSkillResult.none, which ends the step with no agent turn so an agent cannot pick a parked one instead.

## Tests that pin each
- pick: runner/watch.test.ts 'reads THAT pick' and 'the agent ended up picking another aircraft'; plan/command_step.test.ts 'a watch given a pick'.
- empty read: runner/watch.test.ts 'an empty track answer' and 'no reading for 5 minutes' (Supervisor and default mode).
- leaving: plan/command_step.test.ts 'refuses an on_ground, speed 0 row' and 'refuses a taxiing aircraft'.

## Watch out
- NOT changed: the R166 stale/frozen path still swaps to a fresh pick other than the target. In the 17 Dec 09:51 run it switched the followed aircraft three times in a minute. After such a swap the pick is no longer held. Changing that is an owner decision.
- NOT established: why the mission chat has no 'Step 1 of N: <instruction>' line in both 17 Dec runs although step_loop.ts posts one for every step.
- The stale-data question (watchStaleQuestion) still asks and still blocks in Supervisor.
- watchPausedQuestion has no runtime caller now; findings/r155_owner_question.test.ts still imports it.
- In the card's 17 Dec run, 76b453 is very likely SIA203's own hex (memory is reset to the picked row and a learned id is never reused): the empty track was the parked aircraft's, not another aircraft's.
