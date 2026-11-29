---
title: R66 nested grid and shared min/max on both Operation pages
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_a65314fd
cost: { minutes: 19, tokens: 290736 }
id: l-8863e7b4
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/operate.css
  - aux/packages/mission/static/card-size.mjs
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/minion-operate.html
  - aux/packages/mission/static/minion-operate.css
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/mission/static/flow-nav.mjs
  - aux/packages/mission/static/terminal.mjs
  - aux/packages/mission/src/minionui/ui.test.ts
---

Decided: both pages use .operate-shell = 12-col grid (24px gap/padding, 2 minmax(0,1fr) rows); LEFT = .operate-left (cols 1/9, nested 2x2 grid), RIGHT = #assist-panel (cols 9/13, rows 1/-1) and nothing else. .operate-bottom is display:contents so Terminal + Canvas 2 / Assigned tasks are cells of .operate-left; cell placement is by id, so the single-visible/maximized spans in operate.css and minion-operate.css must be id-level too (a class rule loses to the id and the lone panel stayed half width). Minion: min/max reuses card-size.mjs; its card ids are fixed (main/terminal/second) and card-size.mjs is not in this card's owns, so Assigned tasks is mounted as 'second' and mountMinionCardSize() in minion-operate.mjs renames 'Canvas 2' to 'Assigned tasks' after each click (plus a MutationObserver); proper fix is a titles option in card-size.mjs. Terminal panel + <script src=./minion-terminal.mjs> now live in minion-operate.html (minionOperateHtml() in minionui/ui.ts then leaves it alone); the terminal buttons are appended into .term-controls once terminal.mjs has drawn it. flow-nav hides itself when setup is complete, the minion bootstrap un-hides it so the Welcome/Join/Operation steps stay on line 2. Ruled out: a second status-counter block in the overlord step row (counts.mjs already writes #topbar-summary before #stop-slot; it is only restyled with dots). Page-local .btn rules removed, the shared ember.css .btn/.btn-primary/.ghost are used (R39 test now reads ember.css). Watch out: stage-bar.css fades inactive steps with opacity .45 (3.58:1), overridden in operate.css .stagebar .stage-bar-btn:disabled; minion-operate.css must stay free of url( and hex colours (test), so empty-state icons are CSS radial-gradients. Mobile breakpoint is 899px so the 8/4 rail still holds at 900px. Checked in headless Chrome 1440/900/700 with a stub API: chat rect y=128 (under 104px bars + 24px) to bottom 876 (24px pad), no panel intersects it, no AA failures in text audit.
