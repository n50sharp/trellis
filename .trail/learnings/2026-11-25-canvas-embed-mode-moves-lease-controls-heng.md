---
title: Canvas embed mode moves lease controls out of side-panel
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_7e0a5142
id: l-e2ab56de
scope: repo
status: active
src: agent
touches:
  - aux/packages/canvas/static/app.css
  - aux/packages/canvas/static/app.mjs
  - aux/packages/canvas/static/index.html
---

In aux/packages/canvas/static/index.html, .lease-controls lives inside .side-panel, so hiding .side-panel in body.embed would also hide Take over/Pause/Resume/Hand back. app.mjs moves #lease-controls before #canvas-stage inside #canvas-pane only when embed=1, keeping non-embed DOM identical. static-page.test.ts's makeFakeDom omits document.body and insertBefore, so app.mjs guards both.
