---
title: D35 + D37 look leftovers and war-room background
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_95009881
id: l-5948004b
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/static/ember.css
  - aux/packages/browser-ext/static/sidepanel.css
  - aux/packages/canvas/static/theme/ember.css
  - aux/packages/mission/static/assist-panel.css
  - aux/packages/mission/static/background.css
  - aux/packages/mission/static/kanban.css
  - aux/packages/mission/static/minion-operate.css
  - aux/packages/mission/static/operate.css
  - aux/packages/mission/static/terminal.css
---

Kept url(./img/startup.jpg) under prefers-reduced-transparency in aux/packages/mission/static/background.css (lightened scrim from 0.46-0.64 to 0.40-0.56) and removed body::before background: var(--bg) and @media (max-width: 640px) bg-shapes-final.webp override in aux/packages/canvas/static/theme/ember.css so Windows Transparency-off and <=640px screens keep the war-room picture while dropping panel backdrop-filter. Added dark scrollbar-color + ::-webkit-scrollbar rules across ember.css, sidepanel.css, terminal.css, assist-panel.css, operate.css, minion-operate.css, kanban.css. Compacted #canvas-second .panel-header in operate.css to stay on one line at 1440px, set .term-input::placeholder to 11.5px sans in terminal.css so it is not clipped, and removed the nested .card border on #assist-panel > .assist-slot in operate.css and minion-operate.css (putting backdrop-filter: none in ember.css because operate.test.mjs/minion-operate.test.mjs forbid backdrop-filter in page CSS). Note: aux/packages/mission/src/web/static-page.test.ts:457 still asserts R67a's 0.46-0.64 gradient and is outside owns:.
