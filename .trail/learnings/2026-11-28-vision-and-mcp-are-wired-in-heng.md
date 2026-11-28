---
title: "vision and MCP are wired in loop.ts, pane shots are not"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_5bd8cd61
cost: { minutes: 3, tokens: 71487 }
id: l-0ca80a45
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/vision.ts
  - aux/packages/agent-runtime/src/mcp_runtime.ts
  - aux/packages/agent-runtime/src/loop.ts
---

Decided: AgentRuntime constructor (agent-runtime/src/loop.ts) registers visionTools(createModelVisionBackend(...)) and startMcp(registry, profile.mcp_servers); close() closes the MCP handle. A toolset name in DEFAULT_AGENT_TOOLSETS alone does nothing: a spec must be registered. Test: agent-runtime/src/vision_mcp_wiring.test.ts checks the upstream request lists vision_analyze and mcp__demo__hello. Watch out: vision_analyze on a pane id calls paneHost.act({kind:screenshot}) and needs a screenshot {media_type, base64} field on the result; pane controller (pane/src/controller/act.ts StepOutcome) and pane-host.ts do not return bytes yet, so it answers E_UNAVAILABLE. Needs a card owning those files.
