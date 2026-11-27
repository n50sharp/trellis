---
title: Confirm modal before trust mode switch
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_44c3816b
id: l-2174aae5
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/mode.css
  - aux/packages/mission/static/mode.mjs
  - aux/packages/mission/static/mode.test.mjs
  - aux/packages/mission/static/stage-bar.mjs
  - aux/packages/mission/static/stage-bar.test.mjs
---

Decided to export confirmModeChange(doc, {from, to, description}) from aux/packages/mission/static/mode.mjs and call it in both renderModeControl (segment buttons + switchOpBtn) and mountStageBar (aux/packages/mission/static/stage-bar.mjs) before any POST. Ruled out putting confirmation inside createModeController.setMissionMode so the DOM-free controller stays decoupled from UI dialogs; per-minion override selects remain unconfirmed per scope. Watch out: mountStop inside renderModeControl also appends a hidden role=dialog (.stop-modal) to doc.body, so tests and selectors targeting the mode confirm dialog must match .mode-confirm-dialog rather than bare [role=dialog], and FakeDocument lacks doc.addEventListener/focus so optional chaining plus backdrop keydown listener are needed.
