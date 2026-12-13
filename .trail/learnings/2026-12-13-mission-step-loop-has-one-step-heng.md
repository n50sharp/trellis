---
title: Mission step loop has one step-end path and one answer resolver
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_a968cf91
cost: { minutes: 32, tokens: 406694 }
id: l-9d991e2e
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/step_loop.test.ts
  - aux/packages/mission/src/trust/policy.test.ts
  - aux/packages/mission/src/trust/policy.ts
  - aux/packages/mission/src/runner/turn_text.ts
  - aux/packages/mission/src/runner/run_lifecycle.ts
  - aux/packages/mission/src/runner/watch_step.ts
  - aux/packages/mission/src/runner/step_loop.ts
  - aux/packages/mission/src/runner/run.ts
---

## Decided
run.ts (2,690 lines) is split: turn_text.ts (Run record, body helpers, every prompt text incl. watchTurnText), run_lifecycle.ts (RunnerState: every map the runner keeps, MissionRunnerOptions, BLOCK_* reasons, openRun / waitForApp / askOwner, askPaused (the old #pause), untilStop + CUT, halt, cutTalk, endMission, stopTask, forget/remember, turnOf), step_loop.ts (runSteps, tryStep, beforeStep, watchedTurn), watch_step.ts (runWatch, watchOtherWay, watchViaAgent). MissionRunner in run.ts keeps steer, sender, agents, talk turns, runMission and re-exports every name run.ts exported before (index.ts and tests import from run.ts). Modules take the RunnerState object (s) instead of private # fields.
In step_loop.ts every way a step ends is a StepEnd (next / again / back / goto / stop / end) applied only in finishStep: results push, runner note, chat line + step_try journal, delete run.capStep, i, pauseNext. The owner's answer on BOTH questions (unconfirmed once step, watch with nothing chosen) goes through resolveAnswer(answer, run.named, AnswerCtx) -> StepAction, then endOf() maps it to a StepEnd with the path's own payloads. trust/policy.ts (askBeforeEachStep = modes.ts needsRunApproval, askOnceAtStart, askWhenUnconfirmed, reportNoAnswer) replaces every mode string compare in the runner.
## Where the two answer paths still differ (owner decision, kept explicit)
AnswerCtx.worked: unconfirmed step 'confirm' (confirmed by the owner, held recording kept), watch 'skip' (a watch that never started cannot be confirmed). AnswerCtx.retry: unconfirmed 'again' (same step, note), watch {back: chooser index} (results cut from it). Stop: the unconfirmed path passes its try (a 'stopped by you' line + journal), the watch has none (no line). No answer: unconfirmed always says the no-answer line with journal blocked; watch only when reportNoAnswer(mode) at timeout, no journal. All pinned in step_loop.test.ts.
## Watch out
PathEnds values are thunks on purpose: stepTry() bumps the journal seq per step, so building the skip and blocked ends eagerly would shift seq numbers. Going back to an earlier step re-arms the later step's extra try (stuck resets when another step runs); a watch Retry back to the chooser does not (stuck still names the chooser). One deliberate difference: a confirmed step now clears run.capStep like every other step end (before, a retry that then confirmed left the old step number for a later task.blocked without a cap line). A goto naming no step (steer never sends one) now asks again on both paths. In watch_step.ts 'ended' is set inside the askOwner closure: declare it with 'as' so TS does not narrow it to 'time'.
In the code: aux/packages/mission/src/runner/{run,step_loop,watch_step,turn_text,run_lifecycle}.ts, aux/packages/mission/src/trust/policy.ts, tests step_loop.test.ts and trust/policy.test.ts.
