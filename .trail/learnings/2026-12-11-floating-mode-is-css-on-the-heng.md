---
title: "Floating mode is CSS on the body class, never a DOM move, and reads the page's own Stop"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_5ef72cef
cost: { minutes: 34, tokens: 394679 }
id: l-22a3edbe
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/floating.css
  - aux/packages/mission/static/floating.mjs
  - aux/packages/mission/static/floating.test.mjs
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/src/ui/floating.static.test.ts
  - aux/packages/mission/static/chat-cards.mjs
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/src/kanban/fakedom.ts
---

Decided: R199-G floating mode (aux/packages/mission/static/floating.mjs + floating.css) is pure CSS keyed on body.kh-floating: the canvas section goes position fixed inset 0 and #assist-panel goes fixed in a data-corner. Nothing is reparented, because moving the canvas iframe reloads the app. Stop, Resume and Stop everything too press stop.mjs's own #estop and #stop-banner buttons (domStop); the minion has no #estop until card E, so minionFloatingDeps (minion-operate.mjs) POSTs /ops/stop for this machine and DELETEs it to resume. Chat words arrive as the kheira:page-action event (chat-cards.mjs offered), which floating.mjs takes with preventDefault for full_screen and see_through. Approvals are read from the DOM (.assist-approval-actions inside the panel); assist-panel.mjs only fires kheira:chat-needs-you as a trigger. It never calls focus(), except the Alt+Shift+K hotkey, which the owner pressed. Tried and ruled out: computing the panel position in JS (the corner data attribute plus CSS places it and survives resize); letting the approval count beat the stopped state on the pill (Stop withdraws the approvals, so Stopped wins). Watch out: #assist-panel has an id rule with position relative, so floating.css needs position fixed !important, or the panel lands at the shell's top (seen in the browser at 976,4). requestFullscreen must be called before any await in enter() to keep the user gesture; from chat words it is usually refused (no activation), so the panel still floats in the window and says press F11. The minion server whitelist (aux-node/src/minion_pages.ts, card E) does not serve floating.mjs/css yet, so the minion boot imports it optionally. The --float-* tokens (card b2) are not in ember.css yet: floating.css uses var() fallbacks. The idle alpha .78 passes 4.5:1 only with secondary text #e6cfb3 (the old #cfb294 measured 4.04 over white; see idleAlphaFor and docs/91-r199-g-floating-mode-check.md).
