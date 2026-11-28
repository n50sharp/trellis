---
title: "D22 minion terminal row squash, slot flex chain, and D23 mode highlight"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_fd5e3ce1
id: l-3810e595
scope: repo
status: active
replaces: l-59185020
src: agent
touches:
  - aux/packages/mission/static/minion-operate.css
  - aux/packages/mission/static/minion-operate.test.mjs
---

D22: minionui/ui.ts minionOperateHtml injects #terminal-panel as a 4th child of .operate-shell; minion-operate.css had a 3-column 1-row grid (grid-template-rows: minmax(0,1fr)), so #terminal-panel wrapped into an implicit auto row whose content height squashed row 1 (Tasks, Main Canvas, Agent Chat) to a single line. Fixed in minion-operate.css with grid-auto-rows: minmax(0,1fr), .operate-shell:has(> .terminal-panel) placing Tasks+Terminal in col 1 rows 1-2 while .canvas-panel and .assist-panel span grid-row: 1 / -1, and .operate-shell:has(> .terminal-panel) > .terminal-panel > .terminal-slot (and .terminal-slot > .term-root) carrying display:flex; flex-direction:column; flex:1; min-height:0 so .term-log can scroll inside the bounded terminal row instead of being clipped by overflow:hidden. D23: stage-bar.mjs render() only set aria-pressed='true' on stageOf(missionState, currentMode), so during draft/planned only Setting-up was highlighted and none of Apprentice/Operator/Supervisor showed active. Updated render() so mode buttons use aria-pressed=(id === normalizeMode(currentMode)) while Setting-up keeps .is-active.
