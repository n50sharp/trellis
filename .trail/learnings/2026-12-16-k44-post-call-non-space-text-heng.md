---
title: K44 post-call non-space text cut keeps parallel tool calls
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_833cf799
id: l-7431aa87
scope: repo
status: active
replaces: l-79dc7ba8
src: agent
touches:
  - aux/packages/agent-runtime/src/model_call.ts
---

Decided: in aux/packages/agent-runtime/src/model_call.ts, deleted K37 separator word lists (GLUED_SEPARATOR_RE, BARE_SEPARATOR_RE, TOOL_RESULT_RE, repeatedUnits, findSeparatorOffset, detectStreamRunaway, lineEntries). In modelStream, once toolCallsSeen > 0, back-to-back parallel toolcall_start events and whitespace-only text_delta events are allowed; the first text_delta matching /\S/ aborts innerAbort and builds keptReply via keepCallsBeforeText -> trimReply, keeping pre-call thinking/text (sliced to preToolTextLen) and every complete tool call (toolcall_end seen or callArgText parses as a JSON object), dropping incomplete calls and post-call text/thinking. Zero complete calls emit error for K35 retry; >=1 keeps them with stopReason toolUse and one guard_notice (kind loop). sanitizeFusedMessage delegates to trimReply. Ruled out: cutting on a second toolcall_start (breaks 10 existing parallel-call tests in agent-runtime); checking toolcall_end alone (openai-completions defers toolcall_end until EOF). Watch out: openai-completions appends post-call content into the pre-call text block, so preToolTextLen must freeze once toolCallsSeen > 0. Not done: K16 silence guard, prompting, or add-on changes.
