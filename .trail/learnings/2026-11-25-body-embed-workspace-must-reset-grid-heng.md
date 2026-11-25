---
title: body.embed .workspace must reset grid-template-rows
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_7e0a5142
id: l-7c9ed87f
scope: repo
status: active
src: agent
touches:
  - aux/packages/canvas/static/app.css
---

In aux/packages/canvas/static/app.css, @media (max-width: 960px) sets grid-template-rows: minmax(260px, 1fr) minmax(320px, 1fr) on .workspace. In embed mode inside narrower iframes (<960px, such as Operation page dual-canvas frames), body.embed .workspace must also set grid-template-rows: minmax(0, 1fr) in addition to grid-template-columns: minmax(0, 1fr) so #canvas-pane fills the full frame height instead of stopping at row 1.
