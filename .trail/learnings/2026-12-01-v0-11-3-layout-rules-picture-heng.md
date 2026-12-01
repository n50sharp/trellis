---
title: "v0.11.3 layout rules: picture letterbox, address wrap, minimized bar, Menu 95%"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_e2b46acb
cost: { minutes: 9, tokens: 111046 }
id: l-624e9d68
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/minion-operate.css
  - docs/ux/v0113/minion-all-minimized-1440x900.png
  - docs/ux/v0113/minion-all-minimized-390x844.png
  - docs/ux/v0113/minion-connect-browser-1440x900.png
  - docs/ux/v0113/minion-connect-browser-390x844.png
  - docs/ux/v0113/minion-menu-open-1440x900.png
  - docs/ux/v0113/minion-menu-open-390x844.png
  - docs/ux/v0113/overlord-all-minimized-1440x900.png
  - docs/ux/v0113/overlord-all-minimized-390x844.png
  - docs/ux/v0113/overlord-menu-open-1440x900.png
---

Decided: D56 .canvas-shot gets aspect-ratio 16/9 + max-height 100% + object-fit contain + dark rgb background (operate.css, same rule added to minion-operate.css); the old width 100% / height auto made a tall screen taller than the 16:9 .canvas-view (overflow auto), so a scrollbar came and went and the picture flipped (before: scrollH 2142 vs viewH 197, after: equal). D57 .browser-facts dd min-width 0 + overflow-wrap anywhere + word-break break-word in both CSS files, and minion .browser-dialog max-width min(34rem, 100vw - 32px) because the later 34rem rule beat .dialog's own max-width and pushed the dialog off a 390px screen. R92 all-minimized grid align-content start + .minimized-strip align-self start (before: strip 545px/748px tall, after 43px). R93 Menu background rgba(46,29,20,0.95) = ember --surface-1 colour at 0.95, never opacity. Ruled out: backdrop-filter none on the menus (operate.test.mjs and minion-operate.test.mjs forbid the words backdrop-filter, glass, url( and hex colours in page CSS, so use rgb()/rgba() and keep comments free of those words); blur from ember.css .card stays but is invisible behind 95% solid. Watch out: v0113_layout.test.mjs reads both CSS files by selector, keep the selectors .canvas-shot, .browser-facts dd, .operate-left.has-minimized.all-minimized, .minimized-strip, .operate-menu, .menu. Static tests only run through the bridge src/ui/v0113.static.test.ts.
