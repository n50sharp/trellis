---
title: "Review, curator and handover run in the background agent, not the agent loop"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_28429058
cost: { minutes: 1, tokens: 2255 }
id: l-57196073
scope: repo
status: active
src: agent
---

## Decided
- Post-turn review, the daily skills curator and the day/week handover now run as background jobs (one at a time, bg.next -> job -> bg.done). Agent processes are built with in-agent learning off, so a chat agent makes no curation-lane calls and has no curator timer. The turn_outcome's review field is the hand-off.
- The background agent cannot read or write other agents' ledger records through core (ledger.read only returns its own events). It goes through aux-node bus methods instead: history.turn, capsule.list, capsule.append, outcome.update, notes.write, skill.in_use and memory.remember with an agent field. Only the agent named background may name another agent. Its writes carry payload.by = background.
- Sub-agents (delegate children and background jobs) share one helper, makeSubAgent. Child tokens are reported to the parent but no longer count toward the parent's input cap. There is no child token cap and no day budget (R189). The wall-clock, turn and tool-call caps and abort still apply.
- A stopped or failed try reports what it already saved. aux-node hands that list to the next try as earlier_changes, and the review prompt gets an 'Already saved ..., do not repeat' line, so a rerun after bg.stop does not save the same fact twice.
- The watchdog evaluate(job, now, cfg, lastActivity, alive) returns wall_clock, stalled or process_lost. A trigger aborts the job, kills its registered child processes and records the try as failed (the retry ladder applies). A bg.stop records it as stopped, which keeps the attempt.

## Reused
- Hermes: background_review.py _DO_NOT_CAPTURE_BLOCK became DO_NOT_SAVE in jobs.ts. From curator.py, is_paused and should_run_now became the .curator-paused file plus runCuratorIfDue (once a day).
- pi: the sub-agent is a pi-agent-core Agent (as delegate.ts was), stopped through its abort signal.
- VAOS: watchdog.py evaluate and Watcher.trigger became background/watch.ts and BackgroundRuntime.checkWatchdog.
- Kheira: review.ts runReview, outcome.ts ownerSignalUpdate, and loop.ts handleHandover and capsuleFromEvent, which moved to background/handover_job.ts.

## Watch out
- earlier_changes is kept in aux-node's memory, so an aux-node restart loses it.
- Nothing enqueues usage_fold yet, and the in-turn skill-use bump stays.
- Skill writes from the review and the curator go to the background agent's own home skills copy.
- proc.signal is aux/admin-only, so the runtime kills its own registered children.
- AgentRuntimeOptions.inAgentLearning defaults to true only for the old B2 learning.test.ts. Drop it when that test moves.
- api.test.ts (agent.list) and cron.test.ts (handover via context.handover) still expect the pre-C18 behaviour.

In the code: aux/packages/agent-runtime/src/background/{main,runtime,jobs,watch,handover_job,mode}.ts, src/sub_agent.ts, aux/packages/aux-node/src/{memory,background,handover}.ts
