---
title: cu19 mcp__ tool prefix in the Claude bridge
author: dev
date: 2026-12-21
branch: cu19-mcp-prefix
id: l-9625ae23
scope: repo
status: active
src: agent
---

Decided: cu19 ports Hermes directsdk.py tool naming into core/internal/claudebridge: offered tools go to Claude as mcp__kheira__<name>, history tool_use names are prefixed, reply tool_use names lose the prefix (claudebridge.go parseRequest; sse.go WriteSSE). PREFIX and offered_tool_name come from directsdk.py:165 and :583-593.
Ruled out: an inert MCP manifest is NOT needed. Ryzen read-only capture (claude-opus-5-5, real 26 tool names): bare = 400 Third-party apps; mcp__kheira__ prefix alone = READY; prefix + manifest = READY (docs/v1.4.0/cu19/*.ndjson).
Watch out: mapping is per request and only for tools in that request's tools list; a name the model was not offered (or any non-bridge provider) is left byte for byte (claudebridge_test.go historyBody; errors.ts path is cu19b, never touched here).
