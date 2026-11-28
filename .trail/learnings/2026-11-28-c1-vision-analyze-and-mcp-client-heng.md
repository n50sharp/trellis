---
title: "C1 vision_analyze and MCP client: built, not yet registered by the loop"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_5bd8cd61
cost: { minutes: 11, tokens: 198725 }
id: l-1f6892d5
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/mcp.ts
  - aux/packages/tools/src/vision.ts
  - aux/packages/tools/src/vision_model.ts
  - aux/packages/aux-node/src/mcp_home.ts
  - aux/packages/tools/src/index.ts
  - aux/packages/tools/src/registry.ts
  - aux/packages/tools/src/web.ts
  - aux/packages/tools/src/pane.ts
  - aux/packages/aux-node/src/wire_services.ts
  - aux/packages/agent-runtime/src/types.ts
---

Decided: no MCP SDK dependency; tools/src/mcp.ts speaks JSON-RPC itself (stdio newline JSON, http POST with JSON or SSE reply; transport sse uses the same POST path). Tools are mcp__<server>__<tool> (mcpToolName: sanitized, 64 chars, hash on collision), toolset mcp, policy net.request on host mcp.<server> because the core knows no mcp.* action (an unknown action would be forbidden). Above MCP_LAZY_THRESHOLD (15) tools the prompt gets short descriptions and a free-form schema; mcp_tool_search returns the full schema. vision_analyze (tools/src/vision.ts) takes a backend; vision_model.ts builds raw anthropic-messages / openai-completions requests through an injected fetchFor(model) (core egress adds the key), agent model if capabilities has image or vision, else first such catalog model. Servers come from <config>/mcp.toml via aux-node mcp_home.ts into the bus profile (mcp_servers); the TOML subset has no inline tables so env and headers are sub-tables, and secrets are ${vault:NAME} resolved from env TRELLIS_VAULT_<NAME> because no core call returns a secret value. Default toolsets now include vision and mcp. Ruled out: editing loop.ts, registry.ts, pane-host.ts, agents.ts (not owned by this card). Watch out: nothing is live until loop.ts calls startMcp(this.registry, profile.mcp_servers, {fetch, onWarn}) after construction and registers visionTools(...) with createModelVisionBackend (agentModel from the session model, fetchFor = makeCoreFetch(socket, model.egress_profile), screenshot needs a pane-host method that returns image bytes, which PaneToolHost does not have yet). Registry accepts register() after construction and lists tools per model call, so late MCP tools appear on the next call.
