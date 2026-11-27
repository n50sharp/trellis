---
title: "Live model list via core egress, not the browser"
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_af91f8e2
cost: { minutes: 7, tokens: 121435 }
id: l-2ab2f611
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/models_catalog.test.ts
  - aux/packages/aux-node/src/models_catalog.ts
  - aux/packages/agent-runtime/src/fetch.ts
---

decided: the model picker fetches GET /egress/<provider>/v1/models over the core socket (aux-node models_catalog.ts egressModelsGet); the core injects the owner's vault key, so aux and the browser never see it. The egress profile base drops /v1 (see provider-profile-base-drops-v1 learning), so the path is /v1/models for nous, openrouter and openai. Route GET /mission/api/welcome/models?provider=&refresh=1 in mission/src/welcome/api.ts (refresh needs an owner login). Cache 1 h in memory + <stateDir>/models_catalog.json; on failure serve the stale cache, else the PROVIDER_PRESETS list, each with a plain message (upstream body never echoed). context_window/max_output kept only when the API returns them (context_length, context_window, max_output_tokens, top_provider.*), else left out; welcome.save writes the live limit into models.toml via modelInfo, else the old 128000/8192 default. Mirrors Hermes hermes_cli/models.py fetch_api_models (GET {base}/models, data[].id, TTL + stale serve). Nous MCP not used (HTTP API only; no MCP listing checked). ruled out: aux-node importing agent-runtime makeCoreFetch (no dependency edge), a browser-side fetch (would need the key). watch out: the core endpoint comes from deps.coreEndpoint, else port.endpoint, else $TRELLIS_CORE_SOCKET (the core sets it for aux); missions.ts does not pass coreEndpoint (not owned by this card), so a --socket-only launch without the env var shows the built-in list with a message. welcome.mjs must copy the provider object before replacing models: SAMPLE providers are shared.
