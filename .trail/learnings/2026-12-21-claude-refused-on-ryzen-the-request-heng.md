---
title: "Claude refused on Ryzen: the request, not the plan, carries the cause"
author: Heng
date: 2026-12-21
branch: sf/trellis-harness/t_da0b346c
cost: { minutes: 37, tokens: 276473 }
id: l-c3911db9
scope: repo
status: active
src: agent
touches:
  - docs/v1.4.0/cu18-claude-refused-inside-kheira.md
  - core/internal/claudebridge/claudebridge.go
  - aux/packages/skills/src/skills.ts
---

DECIDED (cu18, VERIFIED on Ryzen 21 Dec 2026, claude.exe 2.1.351): the refusal 'Claude says this needs extra usage or a billing change' is claude.exe's own result '400 Third-party apps now draw from your extra usage, not your plan limits' (invalid_request_error). It appears when the CLAUDE_CODE_EXTRA_BODY the bridge writes (core/internal/claudebridge/claudebridge.go start(), settings.json) offers the three tools skills_list + skill_view + skill_manage together (aux/packages/skills/src/skills.ts, copied from Hermes Agent). Any two of them, the trio renamed (_x suffix), or the real 26 tools minus the trio, are answered; descriptions, eager_input_streaming, max_tokens, model (opus, [1m], sonnet) and effort do not matter; SYSTEM and the Windows user winuser behave the same. RULED OUT: plan limit (five_hour 0.03, allowed), which Windows account/sign-in (same Max account in both .credentials.json files, own tokens), flags, [1m]. WATCH OUT: (1) errors.ts claudePlanStop L383-L400 matches /extra usage/i and so hides this sentence behind a plan message; (2) claudeUpstreamLog (errors.ts L413) is console.error in the agent runtime and its line 'claude upstream answer' never reached trellis-aux.log (0 lines of 32 MB), so the raw text is lost; (3) NOT PROVEN: why Claude worked until 19 Dec 16:42Z (ledger: assist failed from 16:42:38, planner without tools still ok at 16:46:24; release 1.3.5 was activated 16:12Z, so not an install); a server-side rule change is a GUESS; (4) NOT DONE: no tool change was made or proposed; renaming the trio would work around a vendor rule and is the owner's decision; (5) the bridge's temp dir is C:\Windows\SystemTemp\kheira-claude-<n> for the SYSTEM service and lives about 2 s. Method kit: docs/v1.4.0/cu18/ (capture.mjs run as SYSTEM through a one-shot scheduled task, step2c-watch.ps1).
