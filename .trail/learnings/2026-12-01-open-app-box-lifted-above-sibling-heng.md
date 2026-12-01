---
title: Open app box lifted above sibling canvas panels
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_414e4231
cost: { minutes: 5, tokens: 67134 }
id: l-bb1a7cf9
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/ui/v0114_d58.static.test.ts
  - aux/packages/mission/static/v0114_d58.test.mjs
---

Decided: the Open app box (.open-app-form, absolute z20 inside .panel-header) was cut off because .canvas-panel is position:relative z-index:1 overflow:hidden, and every panel is its own stacking context so a later panel paints over it. Fix is CSS only in operate.css and minion-operate.css: .canvas-panel:has(.open-app-form:not([hidden])) gets z-index:25 and overflow:visible, and .open-app-form gets max-height:calc(100vh - 140px) with overflow-y:auto. 25 sits under .topbar (30, holds the Menu), .ops-drawer (40) and dialogs (50/60), so those stay on top. Ruled out: a JS change (out of scope) and raising every panel permanently (would put Canvas 2 over the Menu/drawer). Watch out: checking corners with elementFromPoint must inset past the 8px border-radius (inset 9px) or the rounded corner reports a false miss; scrollIntoView the box first at 1280x650 because Canvas 2's box ends at the window edge. docs/ux/v0114/d58-check.mjs drives headless Chrome over CDP against the static dir (before the fix 4 of 9 cases fail, after all pass); v0114_d58.test.mjs only asserts the CSS rules.
