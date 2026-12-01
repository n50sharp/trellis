---
title: "R96 R97 minion header layout, Close app, and alwaysShow Watch/Learn"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_1b11d437
id: l-3dc7dfc4
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/learn.mjs
  - aux/packages/mission/static/learn.test.mjs
  - aux/packages/mission/static/minion-operate.html
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/minion-operate.test.mjs
---

Decided:
1. Reordered #canvas-main .canvas-controls in aux/packages/mission/static/minion-operate.html to match the overlord's operate.html order: #pane-picker, #learn-slot-main, #open-app-name, #open-app-slot (Open app + Close app), #card-size-slot-main.
2. In aux/packages/mission/static/minion-operate.mjs, replaced the owned() check (opened_by === 'owner') with closable() (p.source !== 'browser_ext') in paintCanvas() and closeSelected(), so any pane opened on this machine (by owner, overlord, or mission) shows Close app and posts to POST /mission/api/minion/close-app, while attached browser_ext tabs remain non-closable.
3. In aux/packages/mission/static/learn.mjs, added ctx.alwaysShow (used only by minion-operate.mjs) and isVisible() = alwaysShow || learnVisible(mode), plus loadedOnce in applyModeData() so skills still load when mode is empty. Kept learnVisible(mode) === (mode === 'advisor') unchanged so the overlord page behaviour is untouched.

Ruled out:
- Removing the source !== 'browser_ext' check in closable(): attached Chrome tabs have no local pane controller and existing tests expect them to stay non-closable.
- Changing learnVisible() globally: would break the overlord page, which must only show Watch/Learn in Apprentice (advisor) mode.

Watch out:
- minion-operate.html links ./theme/ember.css which is served from aux/packages/canvas/static/theme/ember.css at runtime, not from aux/packages/mission/static/.
