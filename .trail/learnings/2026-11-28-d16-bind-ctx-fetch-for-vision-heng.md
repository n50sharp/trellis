---
title: "D16: bind ctx.fetch for vision toolset and scope net.request open"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_e1738725
id: l-3441a705
scope: repo
status: active
replaces: l-8113c3d9
src: agent
touches:
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/vision_mcp_wiring.test.ts
  - core/internal/policy/exec_ask.go
  - core/internal/egress/egress.go
  - aux/packages/aux-node/src/agent_profiles.ts
---

AgentRuntime.runTurn in aux/packages/agent-runtime/src/loop.ts now binds ToolContext.fetch (makeCoreFetch with profile 'web', purpose 'tool') whenever toolsets include 'web' or 'vision', so overlord-assist can fetch https images in vision_analyze without exposing web_fetch/web_search. policy.ExecAsk in core/internal/policy/exec_ask.go opens only unmatched default-deny net.request Ask (empty PolicyIDs/Reasons, !Hardline) for agent principals to Permit (prototype-net-open), preserving explicit owner Ask rules, non-agent principals, and Forbid. core/internal/egress/egress.go permits X-Trellis-Purpose: tool when not Forbidden (prototype_open). aux/packages/aux-node/src/agent_profiles.ts keeps 'vision' in ASSIST_TOOLSETS and restores it on upgrade.
