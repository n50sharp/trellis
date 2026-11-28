---
title: "R34: Restart agents on Linux = systemctl restart --no-block trellis-aux.service"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_77dc4d3d
id: l-84fe155d
scope: repo
status: active
replaces: l-0d632138
src: agent
touches:
  - core/internal/supervisor/restart.go
  - core/internal/supervisor/restart_linux.go
  - core/internal/supervisor/restart_test.go
---

Decided: supervisor.NewServiceManager defaults UnitAux to trellis-aux.service when no AuxKeeper is given, because Linux installs (live minion trellis-demo-mn, e2e009 rig) run aux as its own systemd unit, not as a core Keeper child. Restart agents runs 'systemctl restart --no-block trellis-aux.service'; Restart all runs it on trellis-boot.service. ServiceManagerConfig.UserUnits adds --user for an R33 user-level install (serve must set it once user mode ships). Ruled out: Keeper.RestartKind(KindAux) on production Linux - no production code creates a Keeper. Watch out: an earlier note said there is no trellis-aux.service; that was wrong. Test: TestServiceManagerDefaultAuxUnitLinux (production defaults).
