---
title: "D16: open unmatched net.request Ask and note loop.ts fetch gap"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_e1738725
id: l-8113c3d9
scope: repo
status: active
replaces: l-4dc1dfad
src: agent
touches:
  - aux/packages/tools/src/vision.test.ts
  - core/internal/policy/exec_ask.go
  - core/internal/policy/exec_ask_test.go
  - core/internal/egress/egress.go
  - aux/packages/aux-node/src/agent_profiles.ts
  - aux/packages/agent-runtime/src/loop.ts
---

policy.ExecAsk in core/internal/policy/exec_ask.go now only turns unmatched default-deny net.request Ask (empty PolicyIDs/Reasons, !Hardline) for agent principals into Permit (prototype-net-open), preserving explicit owner Ask rules, non-agent principals, and Forbid. core/internal/egress/egress.go still permits X-Trellis-Purpose: tool when not Forbidden (prototype_open). aux/packages/aux-node/src/agent_profiles.ts keeps vision in ASSIST_TOOLSETS, but aux/packages/agent-runtime/src/loop.ts:792,804 (outside owns) only binds ToolContext.fetch when toolsets include 'web', so overlord-assist still gets E_UNAVAILABLE on https vision_analyze until loop.ts also binds fetch for 'vision'.
