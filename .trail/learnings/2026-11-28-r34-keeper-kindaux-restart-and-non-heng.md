---
title: R34 Keeper KindAux restart and non-blocking boot restart
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_77dc4d3d
id: l-0d632138
scope: repo
status: active
replaces: l-d196e854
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

On Linux there is no trellis-aux.service: RestartTargetAux in core/internal/supervisor/restart_linux.go restarts the KindAux child via Keeper.RestartKind(ctx, KindAux) (stop+start in keeper.go) when AuxKeeper is set (or UnitAux if explicitly configured), and RestartTargetAll runs systemctl restart --no-block trellis-boot.service. On Windows restart_windows.go uses AuxKeeper.RestartKind when set, else detached schtasks /End & /Run on TrellisAux and sc.exe stop/start on TrellisBoot. aux/packages/mission/static/restart.mjs treats network reset on POST /ops/restart as restart started and calls waitForReconnect.
