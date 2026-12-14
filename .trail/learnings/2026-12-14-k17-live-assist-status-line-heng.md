---
title: K17 live assist-status line
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_ee425a6e
id: l-016be966
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/assist-panel.test.mjs
---

Decided: put pure status formatting in aux/packages/mission/static/assist-status.mjs (formatAssistStatus, formatDuration) and mount .assist-status in assist-panel.mjs with a 1s interval cleared on close(). Ruled out: changing agent-runtime or step events. Watch out: mission package.json globs static/**/*.test.mjs directly so no .static.test.ts bridge is needed.
