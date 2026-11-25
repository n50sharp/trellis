---
title: operation page shows one mode control
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_c9c57550
id: l-bc4a2f23
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/operate.test.mjs
---

aux/packages/mission/static/operate.mjs mountDynamicSlots: when stage-bar.mjs (T208) mounts, the old mode chip slot #mode-slot is hidden (owner: one mode control only); the chip shows only as a fallback when the stage bar module is absent. Before, the logic was inverted and broke operate.test.mjs once T208 landed on main.
