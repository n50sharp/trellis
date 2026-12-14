---
title: K16 repeat-failure and stall guards in turn_stop
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_87f5646f
id: l-e90221d7
scope: repo
status: active
replaces: l-35511536
src: agent
touches:
  - aux/packages/agent-runtime/src/turn_stop.ts
  - aux/packages/agent-runtime/src/loop.ts
---

Decided: keep per-turn repeat-refusal, repeat-failure, and stall state in turnWatches WeakMap in aux/packages/agent-runtime/src/turn_stop.ts instead of ActiveTurnState in session_store.ts (outside card owns), with repeat and stall kinds in TurnStop/STOP_TABLE ranked after vision and before error/cancelled. Decided: pause STALL_LIMIT_MS (120_000 ms) via enterTurnWait/leaveTurnWait during loop.ts askOwnerToRun and while any tool call is in flight (armTurnStall subscribes to tool_execution_start and tool_execution_end, because pi emits nothing mid-tool and Registry.runTool enforces each tool's timeoutMs), removing isWaitToolCall. Decided: key repeat failures in afterTool by toolName + NUL + normalized error so identical errors across different tools do not trip repeat, and gate beforeTool duplicate-refusal counting on s.approvalDepth === 0 (not isWaiting) so parallel tool execution does not suppress duplicate detection. Watch out: LoopGuard.after appends '[Kheira note: ...]' on the 3rd identical failure, so normalizeToolError strips it; t.mock.timers.enable defaults Date.now() to 0 unless now: Date.now() is passed. Not done here: no changes to aux-node or mission (outside owns); not deployed.
