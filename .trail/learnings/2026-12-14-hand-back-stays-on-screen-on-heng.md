---
title: "Hand back stays on screen on the minion page: the canvas takes keys without scrolling"
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_bf7b2d44
cost: { minutes: 17, tokens: 185058 }
id: l-2859c855
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/ui/minion_takeover.static.test.ts
  - aux/packages/canvas/static/app.mjs
---

## Decided
The Take over / Pause / Hand back bar left the screen because using the app gave the canvas the keyboard, and the browser then scrolled the page that frames the canvas until the app was centred. The mouse wheel over the app is sent to the app while the owner holds it, so they could not scroll back. Two changes: the canvas takes the keyboard without scrolling, and on the minion page the frame is never taller than its box so the framed page scrolls itself and the bar sticks to its top.
## Tried and ruled out
Not caused by hiding, re-rendering or a collapsed frame: the elements stayed in the page and enabled. A sticky bar alone does nothing while the outer box scrolls, because sticky cannot reach across a frame. Confirmed in real headless Chrome (bar gone after clicking the app at 1280x720 and 1920x1080, stays after the fix); a fake DOM cannot show scrolling.
## Watch out
Any new focus() inside the embedded canvas needs preventScroll. Not done: the overlord Operation page (operate.css) still lets its frame be taller than its box, so there the bar no longer jumps away on a click but can be scrolled off by hand; the same max-height rule on its .canvas-view iframe would pin it. Under 900px wide the minion page scrolls as a whole and the bar moves with it.
In the code: aux/packages/canvas/static/app.mjs overlayCanvas mousedown (focus preventScroll); app.css body.embed .lease-controls (sticky); mission/static/minion-operate.css .canvas-view iframe (max-height: 100%); test mission/src/ui/minion_takeover.static.test.ts.
