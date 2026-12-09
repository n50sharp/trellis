---
title: "K4 MCP safety rules: breaker, retry, respawn, scanText, OSV"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_a781e37b
id: l-c95353ab
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/mcp.test.ts
  - aux/packages/tools/src/mcp.ts
  - aux/packages/agent-runtime/src/mcp_runtime.ts
---

Decided: ported Hermes v1.0 MCP safety rules without the MCP SDK. In aux/packages/tools/src/mcp.ts, added McpTransportError (preDispatch vs inFlight), classifyRetrySafety, single stdio respawn on pre-dispatch/read-only (never replaying in-flight writes, and never respawning an explicitly closed client so existing close() tests still hide tools), per-server circuit breaker (threshold 3, 60s cooldown, single half-open probe), and description injection scanning via skills/src/scan.ts scanText. In aux/packages/agent-runtime/src/mcp_runtime.ts, added OSV preflight (extractOsvPackage, osvClassifyEntry, queryOsv) failing open with a warning when OSV is unreachable and blocking MAL-* advisories. Ruled out: adding @trellis/skills to tools/package.json (forbidden by card) or duplicating scanText rules; instead mcp.ts accepts scan?: McpDescriptionScanner defaulting to scanText and mcp_runtime.ts passes scanText from @trellis/skills. Watch out: Registry LoopGuard trips after 3 identical args before the MCP breaker if test calls reuse {}; OSV negative cache must be isolated per osvFetch in tests or a fail-open test poisons the next test's blocked check.
