---
title: R41 shared progress bar refcounting and R39 8px button radii
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_d947c8ae
id: l-132b9d52
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/loading.mjs
  - aux/packages/mission/static/setup.css
  - aux/packages/mission/static/team.css
---

In aux/packages/mission/static/loading.mjs, createPageLoader now reference-counts the shared .trellis-progress-bar per document via a WeakMap (sharedByDoc). Destroying one loader (such as stage-bar.mjs during operate.mjs mountDynamicSlots on mission switch or refresh) only subtracts that loader's localCount and only removes the DOM bar when loaders.size reaches 0, keeping operate.mjs's pageLoader working across subsequent refreshes. In aux/packages/mission/static/setup.css (.os-btn) and team.css (.counter-btn), aligned border-radius to 8px for R39.
