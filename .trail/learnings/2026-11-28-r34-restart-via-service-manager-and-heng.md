---
title: R34 restart via service manager and probation guard
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_77dc4d3d
id: l-3fc7717e
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/minion-operate.html
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/minion-operate.test.mjs
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/operate.test.mjs
  - core/internal/api/api.go
  - core/internal/api/gen/main.go
  - core/internal/api/ops.go
  - schema/v1/core-api.json
---

Implemented core-mediated restart (supervisor.ServiceManager in core/internal/supervisor/restart*.go using systemctl --no-block on Linux and schtasks/sc.exe detached on Windows), core.v1 node.restart (core/internal/api/restart.go, schema/v1/core-api.json), probation guard + ledger audit in core/cmd/trellisd/serve_restart.go (refuses E_CONFLICT while release.ReadStatus ProbationUntil is active), overlord frontdoor /ops/restart (core/internal/fleetd/frontdoor_restart.go), aux-node /ops/restart + tool bridge (aux/packages/aux-node/src/restart.ts), agent tool trellis_restart (aux/packages/tools/src/restart.ts, always asks owner OK via approveExec), and UI restart control + confirm + R41 loading + auto-reconnect (aux/packages/mission/static/restart.mjs wired into operate.* and minion-operate.*). Non-owned wiring lines (tools/src/index.ts, cmd/trellisd/main.go, fleetd/overlord.go, aux-node/src/minion_pages.ts) are listed in .sf/result.json.
