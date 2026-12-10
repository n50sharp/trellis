---
title: D21 R192 fixed Agent Chat width on overlord and minion
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_f695cc90
id: l-3a803b2c
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.css
  - aux/packages/mission/static/minion-operate.css
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/mission/static/minion-operate.test.mjs
---

Decided: changed .operate-shell in aux/packages/mission/static/operate.css and aux/packages/mission/static/minion-operate.css from repeat(12, minmax(0, 1fr)) to minmax(0, 1fr) var(--chat-w, 420px), with .operate-left at grid-column: 1 and #assist-panel at grid-column: 2. Ruled out: changing @media (max-width: 899px) or .assist-maximized rules, because 899px already switches .operate-shell to flex column (390px stacks cleanly) and .assist-maximized already sets #assist-panel grid-column: 1 / -1 (spans full shell width). Watch out: unowned aux/packages/mission/static/operate.test.mjs (lines 1203, 1995-1998) and aux/packages/mission/static/minion-operate.test.mjs (lines 713, 723-724) still assert the old R66 12-column grid regexes.
