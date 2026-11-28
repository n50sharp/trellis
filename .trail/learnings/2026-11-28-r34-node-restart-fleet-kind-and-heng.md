---
title: R34 node.restart fleet kind and minion receiver
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_77dc4d3d
id: l-22fb55b3
scope: repo
status: active
replaces: l-349ada1e
src: agent
touches:
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/aux-node/src/restart.test.ts
  - aux/packages/aux-node/src/skills_home.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/tools/src/index.ts
  - core/cmd/trellisd/main.go
  - core/cmd/trellisd/serve_restart_test.go
  - core/internal/envelope/envelope.go
  - core/internal/fleet/kinds_test.go
---

Registered node.restart in envelope.DefaultPrivilegedKinds (core/internal/envelope/envelope.go), core/internal/fleet/schema/kinds.json + schema/v1/fleet/kinds.json, and payloads/node.restart.json so minions accept forwarded O2M node.restart envelopes. serveRestart (core/cmd/trellisd/serve_restart.go) forwards non-local p.Node via api.Server.RemoteRestart -> fleetRT.RestartNode, and fleetd.RegisterRestart binds r.OnKind(node.restart, handleMinionRestart) on both overlord and minion.
