---
title: R34 non-blocking aux restart and POST network-reset reconnect
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_77dc4d3d
id: l-d196e854
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/restart.mjs
  - aux/packages/mission/static/restart.test.mjs
  - core/internal/supervisor/restart_linux.go
  - core/internal/supervisor/restart_test.go
  - core/internal/supervisor/restart_windows.go
---

In aux/packages/mission/static/restart.mjs (confirm), a network error / connection reset on POST /ops/restart is treated as restart started and proceeds to waitForReconnect, because aux or core can close the socket mid-request when restarting. In core/internal/supervisor/restart_linux.go and restart_windows.go, RestartTargetAux now uses systemctl restart --no-block (Linux) and detached cmd.exe schtasks /End & /Run (Windows) so trellisd and aux-node can flush their reply before aux is stopped. Also removed the erroneous replaces: l-3fc7717e from .trail/learnings/2026-11-28-r34-restart-forwarding-and-minion-receiver-heng.md so both R34 learnings stay active.
