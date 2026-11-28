---
title: R34 restart forwarding and minion receiver
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_77dc4d3d
id: l-349ada1e
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/serve_restart.go
  - core/cmd/trellisd/serve_restart_test.go
  - core/internal/api/api.go
  - core/internal/fleetd/frontdoor_restart.go
  - core/internal/fleetd/frontdoor_restart_test.go
---

serveRestart (core/cmd/trellisd/serve_restart.go) checks isLocalRestartNode and forwards non-local p.Node via api.Server.RemoteRestart (failing E_UNAVAILABLE if nil, never restarting the local node). fleetd.RegisterRestart (core/internal/fleetd/frontdoor_restart.go) binds both the local RestartHandler (for /ops/restart and RestartNode) and r.OnKind("node.restart", r.handleMinionRestart) so minions consume forwarded restarts through their own probation-guarded RestartHandler. Non-owned wiring (envelope.DefaultPrivilegedKinds, fleet/schema/kinds.json, cmd/trellisd/main.go, fleetd/overlord.go, tools/src/index.ts, aux-node/src/minion_pages.ts) is listed in .sf/result.json.
