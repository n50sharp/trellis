---
title: "Minion stream reconnects; restart ends aux before core (touches fleet.ts, main.ts)"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_5cbdffe7
cost: { minutes: 23, tokens: 16015 }
id: l-f56b48fa
scope: repo
status: active
replaces: l-09d26537
src: agent
touches:
  - aux/packages/aux-node/src/fleet.ts
  - aux/packages/aux-node/src/fleet_resubscribe.test.ts
  - aux/packages/aux-node/src/main.ts
  - core/internal/supervisor/restart.go
  - core/internal/supervisor/restart_script_test.go
  - core/internal/supervisor/restart_windows.go
---

Decided (R113i, F4+F5): socketFleetCore.subscribe in aux-node/src/fleet.ts now reopens its fleet.subscribe socket on close or error, with the heartbeat's backoff (computeBackoffMs from node.ts: 250 ms doubling to 5 s); backoff resets on the first ack. One outage reports one error plus a down/up pair to the optional onLink, not a line per failed try. Restart-all on Windows now builds its script in windowsRestartAllScript (supervisor/restart.go, not restart_windows.go, so the order is unit-tested on Linux): schtasks /End aux, sc stop core, sc start core, schtasks /Run aux. main.ts wraps the service error loggers in quietWhileStopping so calls failing during aux's own shutdown log nothing. Ruled out: logging at error level in the subscribe error handler (hid nothing but spammed); relying on the Go order alone (a plain aux stop still races a dying core). Watch out: the old subscribe had no close handler, so a closed stream was silent forever; deliveries sent while the core is down are not replayed. kheira-accept runs on Ryzen, which this card forbids, so tests ran locally with pnpm install --frozen-lockfile in aux/.
