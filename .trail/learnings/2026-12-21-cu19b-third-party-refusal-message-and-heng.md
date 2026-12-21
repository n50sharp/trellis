---
title: cu19b third-party refusal message and boot --log flag
author: Heng
date: 2026-12-21
branch: sf/trellis-harness/t_519cd66a
id: l-5913fc2f
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/errors.ts
  - aux/packages/agent-runtime/src/model_call.ts
  - core/cmd/trellis-boot/main.go
---

Decided: (1) claudePlanStop (aux/packages/agent-runtime/src/errors.ts:385) matches /third-party apps/i before the 402 / /extra usage/i branch (and before its [1m] case) and returns the exact cu19b card sentence ('Anthropic counts this request as a third-party app and bills it to extra usage, it is not a plan limit; add extra usage credit at claude.ai/settings/usage or pick another model; Kheira stopped and did not switch'). (2) executeWithRetryAndFallback (aux/packages/agent-runtime/src/model_call.ts:420) now uses onClaudePlan(turn.effectiveModel) instead of turn.effectiveModel.egress_profile === CLAUDE_PLAN_PROFILE so it matches classifyProviderError and lookAtPicture (model_call.ts:217) when egress_profile is empty and provider is claude. (3) core/cmd/trellis-boot/main.go:99 copies --log into the service args on system install, and adds the installService test seam at line 26 (matching installRunner/installEnv). Ruled out: renaming/prefixing tools or changing claudebridge.go (declined in cu19; owner decision, out of scope); routing agent stderr into trellis-aux.log (larger change, out of scope). Watch out: this supersedes the claim in 2026-12-20-k62p-claude-1m-raw-upstream-answer-heng.md that claudeUpstreamLog lands in trellis-aux.log — agent stderr goes to trellisd -> trellis-boot, so with --log it lands in logs/boot.log, NOT trellis-aux.log. NOT DONE: live install and live refusal check on Ryzen (orchestrator installs later); extra usage credit making Claude answer is NOT PROVEN.
