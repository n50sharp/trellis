---
title: "K54 c4 Claude subscription preset, status route, and bridge profile setup"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_8e1aabe3
id: l-644956f5
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/mission/src/web/routes.ts
  - aux/packages/mission/src/welcome/api.ts
  - aux/packages/mission/src/welcome/providers.ts
  - aux/packages/mission/static/welcome.html
  - aux/packages/mission/static/welcome.mjs
  - core/cmd/trellisd/serve_egress.go
  - core/internal/egress/config.go
  - core/internal/fleetd/frontdoor_provider.go
---

Decided: (1) Added 'claude' preset in aux/packages/mission/src/welcome/providers.ts with api='anthropic-messages', empty key_header/key_scheme, zero cost, and pinned [1m] models plus Haiku 4.5 200K (excluding access-gated Mythos from builtin list); models_catalog.ts serves builtin directly without egress. (2) Kept POST /ops/setup/provider + provider.setup RPC in welcome.mjs submit() for no-key providers (omitting key) so both overlord and minion write [profile.claude] kind='claude-bridge' timeout_s=900 into egress.toml via core/internal/fleetd/frontdoor_provider.go SetupProvider, core/cmd/trellisd/serve_egress.go providerBackend, and core/internal/egress/config.go UpsertProfile. (3) Added checkClaudeCliStatus and GET /mission/api/welcome/claude/status in welcome/api.ts, wired through web/routes.ts and minionui/ui.ts (wire_ui_overlord.ts already delegates /mission/api/* to handleWelcome). Ruled out: putting claude-bridge in aux/ or storing credentials in vault; letting ProviderBackend.Show('') sort claude before nous alphabetically. Watch out: SetupProvider refuses any non-empty key for 'claude', and UpsertProfile omits base_url/secret when Bridge=true so Parse accepts the file.
