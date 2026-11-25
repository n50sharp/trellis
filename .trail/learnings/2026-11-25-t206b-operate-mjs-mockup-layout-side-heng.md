---
title: "T206b operate.mjs mockup layout, side drawer, and canvas probe"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_c9c57550
id: l-3203ea35
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.css
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/operate.test.mjs
---

Moved #kanban and #ops-tabs out of .operate-left into #ops-drawer (toggled by #drawer-toggle-btn with #approvals-badge, closed by #drawer-close-btn and Escape) so operate.html/css match 4-operation.html (3fr Main Canvas over 2fr Terminal + Canvas 2, 340px full-height #assist-panel). Probed canvas URLs in applyCanvasChoice before setting iframe src so failing/sample panes show only EMPTY_PANE_TEXT. Added ensureHtmlCollectionSome() in operate.mjs because tabs-approvals.mjs (outside owns) calls children.some() on HTMLCollection, and added makeSampleFetch() so sample-data mode shows only #sample-tag without stacked HTTP 404 banners. Kept #stage-bar slot and hid #mode-slot when stage-bar.mjs is absent.
