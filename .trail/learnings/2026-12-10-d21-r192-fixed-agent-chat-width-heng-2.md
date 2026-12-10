---
title: D21 R192 fixed Agent Chat width on overlord and minion
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_f695cc90
id: l-41c463ab
scope: repo
status: active
replaces: l-3a803b2c
src: agent
touches:
  - aux/packages/mission/static/minion-operate.test.mjs
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/mission/static/operate.css
  - aux/packages/mission/static/minion-operate.css
---

Decided: changed .operate-shell in aux/packages/mission/static/operate.css and aux/packages/mission/static/minion-operate.css from repeat(12, minmax(0, 1fr)) to minmax(0, 1fr) var(--chat-w, 420px), with .operate-left at grid-column: 1 and #assist-panel at grid-column: 2; updated the 4 R66 grid assertions in aux/packages/mission/static/operate.test.mjs and aux/packages/mission/static/minion-operate.test.mjs to match. Ruled out: changing @media (max-width: 899px) or .assist-maximized rules, because 899px already switches .operate-shell to flex column (390px stacks cleanly) and .assist-maximized already sets #assist-panel grid-column: 1 / -1 (spans full shell width). Watch out: keep --chat-w default at 420px and grid-row: 1 / -1 on both .operate-left and #assist-panel.
