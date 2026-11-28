---
title: R34 restart end-to-end wiring and probation guard
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_77dc4d3d
id: l-0eff2e53
scope: repo
status: active
replaces: l-3fc7717e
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

Wired core node.restart and /ops/restart end-to-end: core/cmd/trellisd/main.go calls serveRestart and binds srv.RemoteRestart and fleetd.RegisterRestart; core/internal/fleetd/overlord.go mounts r.restartRoutes in frontDoor; aux/packages/aux-node/src/wire_ui_overlord.ts, wire_ui_minion.ts, and minion_pages.ts mount createRestartHttpHandler for /ops/restart and whitelist restart.mjs + loading.mjs; aux/packages/tools/src/index.ts exports trellisRestart/restartTools and aux-node/src/skills_home.ts adds restart to DEFAULT_AGENT_TOOLSETS. Note: aux/packages/agent-runtime/src/loop.ts is outside owns, so AgentRuntime still needs restartTools + core.restart wired at merge.
