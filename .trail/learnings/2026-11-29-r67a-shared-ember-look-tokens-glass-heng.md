---
title: "R67a shared ember look tokens, glass, buttons, and browser-ext sidepanel"
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_c83925f1
id: l-eacf3a3b
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/static/ember.css
  - aux/packages/browser-ext/static/sidepanel.css
  - aux/packages/browser-ext/test/ember.test.ts
  - aux/packages/canvas/static/theme/ember.css
  - aux/packages/canvas/static/theme/ember.test.mjs
  - aux/packages/mission/src/web/static-page.test.ts
  - aux/packages/mission/static/background.css
  - aux/packages/mission/static/flow-nav.css
  - aux/packages/mission/static/join.css
  - aux/packages/mission/static/mission-setup.css
---

Updated aux/packages/canvas/static/theme/ember.css and aux/packages/browser-ext/static/ember.css with R67 tokens, glass recipe (.card/.panel/.glass/.topbar/.stepsbar + @supports not backdrop-filter + prefers-reduced-transparency/motion), type scale (Spectral headings, Arial UI), and 40px/32px .btn states. Kept legacy aliases (--bg:#4a382f for routes.test.ts, --grad-btn with #a63f24 for WCAG AA in ember.test.mjs, hex --card/--bg-2). Kept border-radius: 8px on setup-flow .btn and .sp-btn for operate.test.mjs R39, and tokens-only in aux/packages/mission/static/join.css for join.test.mjs. Tuned aux/packages/mission/static/background.css overlay over ./img/startup.jpg and updated aux/packages/browser-ext/static/sidepanel.css with Arial chat (.assist-panel) and R67 controls.
