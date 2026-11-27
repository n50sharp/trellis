---
title: "Context budget is 70% of the model's real window, checked before every model call"
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_f786764d
cost: { minutes: 15, tokens: 229130 }
id: l-2106e75f
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/model_table.ts
  - aux/packages/agent-runtime/src/model_table.test.ts
  - aux/packages/agent-runtime/src/ctx_budget.test.ts
  - aux/packages/context/src/view.ts
  - aux/packages/agent-runtime/src/profile.ts
  - aux/packages/agent-runtime/src/types.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/aux-node/src/agent_profiles.ts
  - aux/packages/context/src/compact.ts
  - aux/packages/mission/src/welcome/providers.ts
---

Decided (Cheng 27 Nov, v0.10.2 A1b): working budget B = 0.70 x (window - reply reserve), no 120k cap (profile budget_cap can still lower it; the 'no cap' value is 1e9, not Infinity, so it survives JSON in bus.hello). Per-turn input cap = 0.70 x window x caps.turns (default 25 calls); an explicit owner value stays, the old fixed 2,000,000 is an old preset and becomes max(2M, scaled). Window lookup order: explicit models.toml > live /v1/models > built-in table > 128k default, in agent-runtime/src/model_table.ts (seeded from Hermes model_metadata.py DEFAULT_CONTEXT_LENGTHS, longest key wins). In the code: AgentRuntime.budgetOf / turnInputCapOf / preflight / contextUsage in agent-runtime/src/loop.ts; preflight runs inside convertToLlm, which pi-agent calls before EVERY model call, so compaction happens mid-turn at B (trigger T2, force) and B is recomputed from turn.effectiveModel; the fallback branch and turn start call compiler.setBudget (view.ts) because the compiler config object is shared by all sessions. aux-node/src/config.ts modelLimits() applies the table at load; agent_profiles.ts ensureOverlordAgentProfiles upgrades old presets on disk (models.toml 128000/200000 windows and Claude 4096 output when the table knows a bigger window; drops budget_ratio 0.45 / budget_cap 120000 lines), keeps a models.toml.bak-<ts> and appends audit/config-upgrades.jsonl. mission providers.ts presets read the table (relative import, mission has no agent-runtime dependency). Meter: GET /mission/api/context?mission= in mission/src/web/routes.ts via a ContextMeterPort (options.contextMeter or service.contextMeter); static/context-meter.mjs polls it. Tried and ruled out: keeping T3 (1.4 x B) as the only mid-turn trigger (1.4 x 0.7 = 98% of the window, too late); treating every 8192 output cap as an old preset (it may be the owner's, only 4096 is). Watch out: compaction at B is more frequent than before, so sprint4 'step 3' needed budget_cap 2000 to keep one compaction in 60 turns, and its main-request lookup must skip the compaction-lane request that now precedes the main call. Open for the node wiring (files not owned by this card): wire_ui_overlord/wire_services must bind service.contextMeter to AgentRuntime.contextUsage (the agent runs in its own process, so it needs a bus method or ledger event; route answers 503 until then). A live 1M-token request through the core egress is checked at release, not in unit tests.
