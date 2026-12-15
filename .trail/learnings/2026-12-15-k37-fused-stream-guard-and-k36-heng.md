---
title: K37 fused stream guard and K36 output limit in modelStream
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_d5209e1e
id: l-ca4a7977
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/model_call.ts
---

Decided: wrap inner stream in modelStream (aux/packages/agent-runtime/src/model_call.ts) using an independent innerAbort controller so runaway replies after a tool call abort with stopReason=error ('stream was interrupted: ...') instead of 'aborted' (which executeWithRetryAndFallback would treat as owner cancel and skip K35 retry). Tracked toolcalls on toolcall_start rather than toolcall_end because pi-ai openai-completions defers toolcall_end until stream EOF. On done, sanitizeFusedMessage cuts finished fused replies before the first separator (or 2nd copy of a >=3x repeated block) and keeps only the first toolCall. maxTokensFor keeps explicit options.maxTokens (summary/compaction), else profile max_tokens/max_output, else DEFAULT_MAX_OUTPUT (8192). Ruled out: aborting caller options.signal directly (triggers cancelled stopTurn); editing session_store.ts/lane.ts/types.ts (outside owns). Watch out: openai-completions merges pre- and post-tool text into one text block, so sanitizeFusedMessage must inspect inside pre-tool text blocks too; bare separator words (cryptocurrency/nope/turns) followed by newline+prose and literal tool_result followed by 'step' (no word boundary) must both match.
