---
title: "After a machine drops out a mission goes on from the step that was running, and looks before it acts"
author: Heng
date: 2026-12-23
branch: sf/trellis-harness/t_50058336
cost: { minutes: 11, tokens: 130658 }
id: l-cd1e666a
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/card/accept.ts
  - aux/packages/mission/src/plan/resume.ts
  - aux/packages/mission/src/runner/step_loop.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/aux-node/src/fleet.ts
  - aux/packages/aux-node/src/overlord_judge.ts
---

## Decided
- When a machine drops out, the task goes out again from the step that was running, not from step 1. Why: the first body was sent again, so finished steps were done twice in the owner's app. In the code: `CardBook.bodyFor` (aux/packages/mission/src/card/accept.ts:238) builds the body right before each dispatch with `dropBodyOf` (plan/resume.ts:157): `resume_from_step` plus the new `resume_after_drop: true`.
- "Dropped" is read from the queue store (the task is ready again and its last run ended `blocked`), not from the ledger poll. Why: aux/packages/aux-node/src/fleet.ts reclaims and dispatches in the same tick, so the ledger poll is always too late.
- The step comes from the "Step N of M" lines in the main machine's ledger (`stepAfterLine`, plan/resume.ts:135). After a restart a dropped task is held until the ledger was read once.
- The interrupted step may be done, half done or not started, so its first try goes only through the agent, which is told to look at the app first (`dropWords`, runner/turn_text.ts:141; `agentOnly`, runner/step_loop.ts:582). A saved skill or a direct command would repeat the step blindly.
- When only the link was gone the machine worked on, and its own later step wins (`fromOwnStep`, runner/run.ts:97).
- Step results now ride on the next step line and are kept per task (`keepStepResults`, aux/packages/aux-node/src/overlord_judge.ts:316). Why: a task that goes on from step 3 reports only steps 3 and later at its end, so an unchecked step 2 vanished from the end report.

## Tried and ruled out
- Reusing Continue (a new task with `resume_of`): it is the owner's act, resets the two tries, and must stay as it is.
- Resuming on another machine from the step: the app's state is on the machine that dropped out, so a capability task that goes elsewhere starts as planned.
- Letting the task's last results overwrite the earlier ones: right only when every run starts at step 1.

## Watch out
- Anything that changes the "Step N of M" wording in runner/step_loop.ts changes where a dropped task goes on; `stepAfterLine` reads it.
- In `keepStepResults` a result of step n replaces those kept for n and later. A ledger replay never overrides what the process heard itself.
- Not done: an older minion goes on from the step but without the look-first words, and with every step done it does the last one again. A pick made in a step before the drop ("that same one") is lost when the machine itself restarted. A task without planned steps has no step lines, so it starts over with the warning. The breaker's own chat line after the second drop still reads "failure_breaker" (chat/project.ts). None of this was tried on a real machine that dropped out, only in tests.
