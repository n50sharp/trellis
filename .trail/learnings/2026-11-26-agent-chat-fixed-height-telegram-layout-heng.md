---
title: Agent Chat fixed-height Telegram layout
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_de832adf
id: l-4e626e1b
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/assist-panel.css
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/assist-panel.test.mjs
  - aux/packages/mission/static/mission-setup.css
  - aux/packages/mission/static/operate.css
  - aux/packages/mission/static/team.css
---

In aux/packages/mission/static/assist-panel.mjs and assist-panel.css, made .assist-panel a fixed-height flex column (height: 100%; min-height: 0) with .assist-log as the sole scroll container (flex: 1 1 0%; overflow-y: auto). Added scroll-position tracking (isNearBottom, scrollToBottom, userScrolledUp) and a .assist-new-messages chip outside .assist-log that shows when new messages arrive while scrolled up. Replaced the single-line input with a multi-line textarea (.assist-input, Enter sends, Shift+Enter inserts newline, auto-resizes up to ~4 lines) and added .assist-suggestions above .assist-form. Constrained grid row height (grid-template-rows: minmax(0, 1fr)) and added @media (max-width: 900px) fixed chat heights in mission-setup.css, team.css, and operate.css. Watch out: operate.html puts .assist-panel on both the outer <aside> and #assist-slot, so .assist-slot.assist-panel needs height: 100% on narrow viewports.
