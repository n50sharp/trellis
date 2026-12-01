---
title: D52 rework stagebar and canvas-header wrap
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_6f25f048
id: l-a4dbe159
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/ui/d52.static.test.ts
  - aux/packages/mission/static/operate.css
  - docs/ux/v0112/operate-1440x900.png
  - docs/ux/v0112/operate-390x844.png
---

In aux/packages/mission/static/operate.css and aux/packages/mission/src/ui/d52.static.test.ts: Decided: (1) Set .stagebar .stage-slot to flex: 0 0 auto; max-width: 100% and at @media (max-width: 899px) wrap .stagebar, .stage-bar, .stage-notes, and .topbar-summary with height: auto so .stage-notes never overlaps .stage-slot at 390x844; (2) at @media (max-width: 600px), wrap .panel-header and .canvas-controls (including #canvas-second) with select min-width: 0; flex: 1 1 120px and .btn white-space: nowrap so .canvas-controls never overflows left over h2 ('Main Canvas'). Ruled out: horizontal scroll on .stagebar with flex: 0 1 auto (which shrinks .stage-slot and causes overlap). Watch out: #canvas-second .panel-header has higher specificity than .panel-header, so mobile rules must target both.
