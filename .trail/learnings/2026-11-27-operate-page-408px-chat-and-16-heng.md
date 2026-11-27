---
title: "Operate page 408px chat and 16:9 canvas"
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_420e761b
id: l-2311e33a
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.css
  - aux/packages/mission/static/operate.test.mjs
---

Decided: widened .operate-shell desktop right column from 340px to 408px (1.2x) in aux/packages/mission/static/operate.css while leaving the <=900px mobile rule untouched; set container-type: size on .canvas-view and sized .canvas-view iframe with width: min(100cqw, 100cqh * 16 / 9), height: min(100cqh, 100cqw * 9 / 16), inset: 0, margin: auto so both Main Canvas and Canvas 2 center a 16:9 stage without stretching. Ruled out: aspect-ratio: 16/9 on the flex/grid child alone because it can overflow the shorter container axis. Watch out: .canvas-view must retain min-height: 0 and flex: 1 so container-type: size resolves against the grid row height.
