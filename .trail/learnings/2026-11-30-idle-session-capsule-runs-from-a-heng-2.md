---
title: "Idle session capsule runs from a timer, never at turn start (R82-C1)"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_0d56e071
cost: { minutes: 4, tokens: 12012 }
id: l-28f7a2a6
scope: repo
status: active
replaces: l-b2ed76f6
src: agent
touches:
  - aux/packages/agent-runtime/src/idle_capsule_r82.test.ts
  - aux/packages/agent-runtime/src/loop.ts
---

Decided: decide() returning session_capsule (idle >= 30 min, T4) was never acted on (loop.ts only handled action compact), so Agent Chat resent ~36k tokens of old chat for 'Reply OK'. Now AgentRuntime.armIdleCapsule (end of runTurn, unref'd setTimeout of idleCapsuleMs, default SESSION_IDLE_MS) calls runIdleCapsule -> runCompaction({trigger:'T4', force, coverAll}). compact() got two options: coverAll (cut = whole view, empty verbatim tail, so the next epoch is frozen prefix + capsule) and shouldAbort (asked once after the summary, before any ledger write; the call that returns false is the point of no return). Capsule level stays 'segment' on purpose: rebuildSessionFromLedger replays from covers[1] of the last compaction event and handover('session') takes segments as children; a level 'session' capsule inside the live session would break both. Turn start (runTurn) only stops the timer (stopIdleCapsule): a summary still running is cancelled via IdleCapsuleRun.cancelled and dropped; one already committing is awaited. No summary call ever runs inside a turn. Skipped for cron/unattended turns and when the view is under IDLE_CAPSULE_MIN_TOKENS (3000, about one capsule; the constant lives in loop.ts because context/src/index.ts is not an owned file). Also one aux log line per turn ('turn timing': pre_ms, model_ms[] per call, tools_ms, ledger_ms, total_ms) from TurnTiming kept in AgentRuntime.turnTimings; ledger_ms is summed inside appendLedgerReceipt by turn id. Ruled out: running the summary at turn start (puts the owner's reply behind a model call); fake timers in the test (the fake core uses real sockets), so idleCapsuleMs is an option and tests use 150 ms. Watch out: when a turn ends the timer is re-armed, but a stale summary still running makes runIdleCapsule return early (session.idleCapsule is set); runIdleCapsule's finally therefore re-arms the timer after a cancelled run, or that chat would never get a capsule. Do not mutate ctxState from the timer path after the commit point.
