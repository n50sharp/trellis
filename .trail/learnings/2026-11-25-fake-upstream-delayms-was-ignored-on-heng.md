---
title: fake upstream delayMs was ignored on tool-call steps without text
author: Heng
date: 2026-11-25
branch: main
id: l-1d11523c
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/test-harness.ts
---

decided: aux/packages/agent-runtime/src/test-harness.ts now sleeps step.delayMs before the tool_use blocks (anthropic_tool_calls and openai_tool_calls) when there is no textBefore. Before, delayMs only paced text chunks, so t080 'turn.steer for a running turn' had a 0ms model call: the steer raced the second call and sometimes landed after the last call (loop.ts turns it into a follow_up; assertion 'second call saw: go'). Passed or failed by timing, not by T158 (skills package). watch out: any steer/cancel test that wants an open model call must use a delayMs on a step; text steps pace per chunk, tool-call steps now hold once.
