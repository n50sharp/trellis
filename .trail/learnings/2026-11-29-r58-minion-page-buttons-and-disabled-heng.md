---
title: R58 minion page buttons and disabled states
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_44721ad6
id: l-986d15c7
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/minion-operate.css
  - aux/packages/mission/static/minion-operate.test.mjs
  - aux/packages/mission/static/open-app.mjs
  - aux/packages/mission/static/open-app.test.mjs
---

Updated aux/packages/mission/static/open-app.mjs (mountOpenApp) so the Open app... toggle uses btn btn-primary btn-small and open() calls refreshState() immediately so Open stays disabled while machines load or submit() is busy. Updated aux/packages/mission/static/minion-operate.css to define .btn:disabled, .btn:disabled:hover, and .btn-primary (matching mission.css), aligned .canvas-controls select/input padding to 4px 10px, and matched .open-app-actions button[disabled] opacity to 0.45. Kept Menu as secondary btn btn-small and left assist-panel.* untouched.
