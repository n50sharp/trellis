---
title: "body.embed .workspace uses grid-template-rows: auto"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_d947c8ae
id: l-720af9f3
scope: repo
status: active
replaces: l-7c9ed87f
src: agent
touches:
  - aux/packages/canvas/static/app.css
---

In aux/packages/canvas/static/app.css, body.embed .workspace now sets grid-template-rows: auto (replacing minmax(0, 1fr)) alongside grid-template-columns: minmax(0, 1fr). It still overrides @media (max-width: 960px) two-row stacking in narrow iframes, while letting body.embed size to its full content height (meta bar + lease controls + 16:9 .canvas-stage) so app.mjs postEmbedHeight can report the total height to operate.mjs and minion-operate.mjs for a single outer .canvas-view scrollbar.
