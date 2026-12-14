---
title: K16 repeat-failure and stall guards in turn_stop
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_87f5646f
id: l-35511536
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/turn_stop.ts
---

Decided: keep per-turn repeat-refusal, repeat-failure, and stall state in a WeakMap (turnWatches in aux/packages/agent-runtime/src/turn_stop.ts) instead of adding fields to ActiveTurnState in session_store.ts (outside card owns), and add repeat and stall kinds to TurnStop/STOP_TABLE ranked after vision and before error/cancelled so stall beats the abort-induced cancelled stop while denial_breaker still wins over repeat. Decided: pause the STALL_LIMIT_MS (120_000 ms) timer via enterTurnWait/leaveTurnWait during loop.ts askOwnerToRun and while escalate, escalation_status, pane_act, or app_learn start/delete_all/watch are in flight, and skip both guards when turn.explore is set. Watch out: LoopGuard.after appends '[Kheira note: ...]' on the 3rd identical failure of live_ui/runner tools, so normalizeToolError strips that trailing note before comparing consecutive failures; also t.mock.timers.enable({ apis: ['setTimeout', 'Date'] }) defaults Date.now() to 0 unless now: Date.now() is passed, which breaks EXPLORE_MARK's 10-16 digit timestamp regex. Not done here: no changes to aux-node or mission (outside owns); not deployed.
