---
title: C1 vision_analyze and MCP client design (wired in loop.ts)
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_5bd8cd61
cost: { minutes: 1, tokens: 34792 }
id: l-44cc34ff
scope: repo
status: active
replaces: l-1f6892d5
src: agent
---

Decided: no MCP SDK dependency; tools/src/mcp.ts speaks JSON-RPC itself (stdio newline JSON, http POST with JSON or SSE reply; transport sse uses the same POST path). Tools are mcp__<server>__<tool> (mcpToolName: sanitized, 64 chars, hash on collision), toolset mcp, policy net.request on host mcp.<server> because the core knows no mcp.* action. Above MCP_LAZY_THRESHOLD (15) tools the prompt gets short descriptions and a free-form schema; mcp_tool_search returns the full schema. vision_analyze (tools/src/vision.ts) takes a backend; vision_model.ts builds raw anthropic-messages / openai-completions requests through an injected fetchFor(model) (core egress adds the key), agent model if capabilities has image or vision, else first such catalog model. Servers come from <config>/mcp.toml via aux-node mcp_home.ts into the bus profile (mcp_servers); TOML subset has no inline tables so env and headers are sub-tables, secrets are ${vault:NAME} resolved from env TRELLIS_VAULT_<NAME> because no core call returns a secret value. Default toolsets include vision and mcp. Both ARE live: AgentRuntime in agent-runtime/src/loop.ts calls startMcp and registers visionTools (see l-0ca80a45). Watch out: pane-id screenshots still answer E_UNAVAILABLE until pane/src/controller/act.ts returns the screenshot bytes in StepOutcome.
