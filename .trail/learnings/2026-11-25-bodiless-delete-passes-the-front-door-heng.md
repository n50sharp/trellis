---
title: Bodiless DELETE passes the front-door same-origin check
author: Heng
date: 2026-11-25
branch: main
id: l-2a78b1e4
scope: repo
status: active
src: agent
touches:
  - core/internal/fleetd/canvas.go
  - core/internal/fleetd/frontdoor_stop_test.go
---

Decided: canvasSameOrigin skips the application/json content-type rule for a DELETE with ContentLength 0 (Origin and Sec-Fetch-Site checks still apply). The Stop sheet's Resume (aux/packages/mission/static/stop.mjs) sends DELETE /ops/stop with Accept only, so resume was 403 E_FORBIDDEN from the real UI and from e2e009 M3; the unit rig (frontdoor_stop_test.go do) always added Content-Type and hid it, it now leaves it off for a bodiless DELETE like the browser. Why safe: a cross-site DELETE is always CORS-preflighted; the JSON rule exists to stop simple cross-site form POSTs. Test: TestFrontDoorStopLifecycle step 4, plus a foreign-Origin bodiless DELETE stays 403.
