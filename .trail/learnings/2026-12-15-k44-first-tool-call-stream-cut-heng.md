---
title: K44 first-tool-call stream cut replaces separator lists
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_833cf799
id: l-79dc7ba8
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/model_call.ts
---

Decided: in aux/packages/agent-runtime/src/model_call.ts, replaced K37's separator word lists (GLUED_SEPARATOR_RE, BARE_SEPARATOR_RE, TOOL_RESULT_RE, repeatedUnits, findSeparatorOffset, detectStreamRunaway, lineEntries) in modelStream and sanitizeFusedMessage with one structural rule: a reply is over at its first complete tool call. Once toolcall_start has been seen (toolCallsSeen > 0), any subsequent toolcall_start or any text_delta containing a non-whitespace character (/\S/) aborts innerAbort via keepUpToFirstCall (keeping thinking + pre-call text + first tool call if toolcall_end was seen or callArgText parses as a JSON object; otherwise error + K35 retry). Whitespace-only text deltas after the call are ignored without aborting. modelStream records preToolTextLen per contentIndex while toolCallsSeen === 0 so sanitizeFusedMessage strips post-call text/whitespace that pi-ai openai-completions appends into the pre-call text block, and drops every block after the first toolCall (including extra calls). Why: live 1.2.9 K43 hit unlisted criatura/tick junk and multi-call runaways (74 calls in b2, 2 identical type calls in a2). Ruled out: checking toolcall_end alone, because pi-ai openai-completions defers toolcall_end until stream EOF. Watch out / NOT done: enforcing one tool call per reply breaks 10 existing multi-call tests across 7 unowned test files in aux/packages/agent-runtime/src/ (memory_tools_c9.test.ts, r181_wall_hang.test.ts, runtime.test.ts, sprint4.test.ts, sprint5.test.ts, background/runtime.test.ts, turn_stop.test.ts); all tests in model_call.test.ts pass on Ryzen, while those 7 unowned test files were not edited (outside owns:) and fail under kheira-accept.
