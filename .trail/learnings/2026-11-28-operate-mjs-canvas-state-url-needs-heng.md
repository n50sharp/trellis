---
title: operate.mjs canvas-state URL needs the missions segment
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_8bc21fd0
cost: { minutes: 9, tokens: 50563 }
id: l-8ff5081b
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/mission/static/operate.mjs
---

Decided: operate.mjs canvasStateUrl is apiBase/missions/<id>/canvas-state, matching the RE in mission/src/canvasstate/api.ts (same missions/ segment as open-app). Ruled out: relaxing the server RE. Watch out: the first version used apiBase/<id>/canvas-state, 404'd silently (loadCanvasState swallows errors, canvasServer stays false, page falls back to sessionStorage), and the test fake accepted both paths so it stayed green; the fake now accepts only the real path. Also the R41 remount test's fake held any URL containing /missions, which now also matches canvas-state; it matches only the mission list (/\/missions(\?|$)/).
