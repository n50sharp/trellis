---
title: "R30+D6: provider.setup PermAux RPC and minion Welcome live models"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_5a2bccf2
id: l-e8d7e5c1
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_minion.test.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/mission/src/minionui/ui.test.ts
  - aux/packages/mission/src/minionui/ui.ts
  - core/cmd/trellisd/serve_egress.go
  - core/internal/api/api.go
  - core/internal/api/gen/main.go
  - core/internal/api/ui_test.go
  - core/internal/fleetd/frontdoor_provider.go
  - schema/v1/core-api.json
---

Extracted fleetd.SetupProvider (core/internal/fleetd/frontdoor_provider.go) and exposed it as PermAux JSON-RPC method provider.setup (core/internal/api/api.go, core/cmd/trellisd/serve_egress.go, schema/v1/core-api.json). Minion Welcome (aux/packages/mission/src/minionui/ui.ts, aux/packages/aux-node/src/wire_ui_minion.ts) calls provider.setup on POST /ops/setup/provider, checks secret.list on GET /ops/setup/provider so key_set and 'A key is stored. Leave empty to keep it.' work like the overlord, and serves GET /mission/api/welcome/models through createModelsCatalog + egressModelsGet. Watch out: aux/packages/aux-node/src/main.ts only passes coreEndpoint to wireMinionPages when panes.controller is set, so wireMinionPages falls back to process.env.TRELLIS_CORE_SOCKET; Unix socket tests in core/internal/api need TMPDIR=/tmp when default TMPDIR exceeds 108 bytes.
