---
title: "e2e009 F3: poll the traces API softly after the overlord restarts"
author: Heng
date: 2026-11-26
branch: e2e-ui
id: l-b7b2d855
scope: repo
status: active
src: agent
touches:
  - core/e2e/e2e009/fleet_tail_test.go
---

decided: fleet_tail_test.go f3Traces polled rig.traces (fatal on non-200) right after startOverlord; the overlord app answers 502 until trellis-aux.service is serving again, which on a loaded host (load 18) made F3_Traces fail although the product was fine. The post-restart poll now uses tracesSoft (non-200 = not yet) and the 60 s waitUntil bounds it. ruled out: waiting longer in startOverlord (it only waits for the realm, the app is a second unit). watch out: any e2e009 poll that runs right after startOverlord must use a soft call, not a Fatal helper.
