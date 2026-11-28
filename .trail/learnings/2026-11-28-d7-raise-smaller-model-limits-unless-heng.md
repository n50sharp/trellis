---
title: "D7: raise smaller model limits unless pinned and map stale model names"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_f8250e05
id: l-b40e60ea
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/model_table.test.ts
  - aux/packages/agent-runtime/src/model_table.ts
  - aux/packages/aux-node/src/agent_profiles.test.ts
  - aux/packages/aux-node/src/agent_profiles.ts
  - aux/packages/aux-node/src/config.test.ts
  - aux/packages/aux-node/src/config.ts
  - aux/packages/mission/src/welcome/api.test.ts
  - aux/packages/mission/src/welcome/api.ts
  - aux/packages/mission/src/welcome/welcome.test.ts
  - aux/packages/mission/src/welcome/welcome.ts
---

In model_table.ts (upgradeLegacyWindow, upgradeLegacyMaxOutput), config.ts (modelLimits), and agent_profiles.ts (upgradeModelsText, ensureOverlordAgentProfiles), any models.toml context_window or max_output smaller than the built-in table or live /v1/models value is raised at start (with backup and audit/config-upgrades.jsonl), unless the section has pinned = true (owner's explicit choice). Agent caps.input_tokens smaller than 0.70 x window x turns are raised similarly unless pinned. Stale model names in agents/*.toml and welcome.json are loosely matched (case/spacing/version punctuation without crossing families or major versions via matchStaleModel) against the live/cached provider list at start and when GET /mission/api/welcome/models loads (welcome.ts reconcileLiveModels, api.ts handleWelcome). In welcome.mjs, when a live/cached list loads and nothing matches, #welcome-error shows 'The model <x> is not offered by <provider> any more - pick another'; when the live list is unavailable (builtin/404), nothing changes.
