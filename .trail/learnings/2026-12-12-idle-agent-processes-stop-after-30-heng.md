---
title: "Idle agent processes stop after 30 min in AgentManager, not in the callers"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_e47f9265
cost: { minutes: 7, tokens: 103418 }
id: l-db8b37a2
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/agents.ts
  - aux/packages/aux-node/src/agents.test.ts
---

Decided: the idle stop lives in aux-node/src/agents.ts (AgentManager.sweepIdle, one unref'd 60 s interval started on the first agent start and cleared when no agent is left or in closeAll). Every caller of turn.run (api.ts chat.send, cron.ts dispatch, fleet/minion paths) goes through the agent peer, so trackTurns wraps peer.call for turn.run / turn.btw / context.handover: in flight blocks the stop, start and end restart the clock. Open approvals = exec_approval.watch in flight (trackApproval around the bus extension handler); notice / unwatch count as activity. startAgent on a live agent also restarts the clock (a send, session.warm or cron job is use). Stop path is signalAgent(agent,'stop') = the same as agent.signal stop; the entry is marked stopping first so getRunningEntry / listRunningEntries stop handing it out, and a startAgent that meets a stopping entry waits for its close (kill after 5 s) and then starts a fresh launch. Background agent (own 15 min rule in background.ts tick) and paused agents are skipped. Ruled out: touching api.ts / cron.ts to report turns (not owned, and would miss the minion path); counting session.warm / context.usage as a turn (the chat page warms on open and the meter polls, either would keep it alive forever). Watch out: a mission step is a turn.run in flight, so it blocks the stop by itself; no log line is emitted because AgentManager has no logger and api.ts is not owned, the probe on Ryzen (no agent-runtime process after 35 min) is the measurement. Cold first word after a stop costs one process start (~1-2 s per research/v1.2/00-plan.md; the only F1 'assist timing' on record is a warm stub turn, first_say_ms 120, total 1453 ms).
