---
title: C2 execute_code and delegate_task
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_02968008
id: l-1d7a7668
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/loop.ts
---

Implemented execute_code (aux/packages/tools/src/code_exec.ts) using a per-run localhost HTTP JSON-RPC bridge with bearer token so Python/JS scripts can call other session tools through Registry.runTool, gated by exec.run (D14 askOwnerToRun). Implemented delegate_task (aux/packages/tools/src/delegate.ts + aux/packages/agent-runtime/src/delegate.ts) running up to 3 parallel child Agents with depth=1 enforcement (hidden and rejected at depth>=1), shared parent caps/usage, parent-turn ledger events (delegate_start/delegate_end/usage), and childAborts wired into cancelTurn/wallTimer. Left tools/src/index.ts and DEFAULT_AGENT_TOOLSETS untouched per card C1/C2 ownership split.
