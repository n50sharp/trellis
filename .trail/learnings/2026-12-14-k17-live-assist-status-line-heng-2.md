---
title: K17 live assist-status line
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_ee425a6e
id: l-2056edeb
scope: repo
status: active
replaces: l-016be966
src: agent
touches:
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/assist-status.mjs
  - aux/packages/mission/static/assist-status.test.mjs
---

Decided: put pure status formatting in aux/packages/mission/static/assist-status.mjs (formatAssistStatus, formatDuration) and mount .assist-status in assist-panel.mjs with a 1s interval cleared on close(). Pass openApprovals() (filtered with approvalIsOpen) to formatAssistStatus, and format retries as 'Tried <what> N times, refused each time'. Ruled out: changing agent-runtime or step events. Not done: 'Watching the page' is not wired in assist-panel.mjs because no caller of mountAssist passes opts.watching and callers are outside owns:. Watch out: mission package.json globs static/**/*.test.mjs directly.
