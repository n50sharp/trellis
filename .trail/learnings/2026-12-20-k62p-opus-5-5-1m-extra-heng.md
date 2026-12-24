---
title: "k62p Opus 5.5 [1m] extra usage: not reproduced, nothing built"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_0cc3a1f3
cost: { minutes: 19, tokens: 150456 }
id: l-ceeddeac
scope: repo
status: active
src: agent
touches:
  - core/internal/egress/bridge.go
  - aux/packages/agent-runtime/src/errors.ts
  - core/internal/claudebridge/claudebridge.go
  - core/internal/claudebridge/sse.go
---

STOPPED per card step 2 (cannot reproduce). VERIFIED on Ryzen 20 Dec 2026 with claude.exe 2.1.351, owner's own max_5x login (user winuser, not SYSTEM), bridge argv copied from claudebridge.go argv(): (1) Local capture server (ANTHROPIC_BASE_URL=127.0.0.1, OAuth login kept): the CLI sends the SAME request for --model 'claude-opus-5-5[1m]' and 'claude-opus-5-5': body.model is claude-opus-5-5 (the [1m] suffix is cut by the CLI), same anthropic-beta list (claude-code, oauth, interleaved-thinking, context-management, per-turn-control, mid-conversation-tool-changes, thinking-token-count, effort, thinking-display-updates, extended-cache-ttl), NO context-1m beta, also for a 700 KB prompt. So the 1M-context-beta and suffix-passed-wrongly candidates are ruled out for CLI 2.1.351. (2) Real upstream, bridge argv, one-word ask: [1m] and plain both answered 'ready', also with CLAUDE_CODE_EXTRA_BODY carrying pi-ai style tools, betas, thinking adaptive, output_config effort, max_tokens, temperature, and CLAUDE_CODE_MAX_OUTPUT_TOKENS=64000. (3) A 220K-token prompt on [1m] (over 200K) was answered, so 'prompts over 200K cost extra usage' is ruled out. (4) pi-ai (vendored 1.5.2, api/anthropic-messages.js getBetaFeatures) never adds a context-1m beta, and claudebridge.Run forwards only the body, never headers, so 'the bridge forwards the context-1m beta' is not how it works. model_table.ts gives claude-opus-5 a 1M window with or without [1m], so plain does not compact earlier. (5) trellis-aux.log on Ryzen (C:\ProgramData\Trellis\logs) holds only the translated sentence (two lines 19 Dec 16:46 and 16:47 UTC, source fleet/missions); the raw upstream status and text are logged nowhere. NOT verified (guesses): SYSTEM-account CLI state, a mid-run Anthropic-side rule change at 19 Dec 16:40 UTC, a real mission-length conversation with tool_use and thinking blocks, a rate-limit window state. WATCH OUT: no log change was built because the only place that sees the raw text (core/internal/egress/bridge.go answering the error, or model_call.ts logging classifyProviderError) is outside this card's owns; errors.ts claudePlanStop (L383) is pure and has no logger. Next step for whoever picks this up: add the raw status and message (cut to 500 chars) to the log from model_call.ts or egress, then catch one live failure on Ryzen. Repro kit: capture script cap.mjs and matrix.mjs, still on Ryzen in C:\Users\winuser\AppData\Local\Temp\k62p-*.mjs.
