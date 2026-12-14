---
title: K12 mission pane_open uses paired real browser
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_d0b10efc
id: l-23af6f90
scope: repo
status: active
replaces: l-b267b1f7
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext.test.ts
  - aux/packages/aux-node/src/browser_ext.ts
---

Decided: isMissionStamp/plainStamp in aux/packages/aux-node/src/browser_ext.ts accepts { mission_id, task_id, in_canvas? } stamps (what paneAppHost and pane controller actually send) as plain opens so implicitReal opens a new Edge tab when paired, and own.open falls back to Kheira's own pane when the paired add-on does not answer. Ruled out: keying on stamp.source === 'mission_task' (never sent in production) or throwing E_UNAVAILABLE on paired-but-silent mission opens. Watch out: real_browser: false or unpaired add-on still falls back to own pane.
