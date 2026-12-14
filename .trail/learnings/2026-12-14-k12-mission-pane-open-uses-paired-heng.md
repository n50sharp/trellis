---
title: K12 mission pane_open uses paired real browser
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_d0b10efc
id: l-b267b1f7
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext.test.ts
  - aux/packages/aux-node/src/browser_ext.ts
---

Decided: plainStamp in aux/packages/aux-node/src/browser_ext.ts now treats stamp.source === 'mission_task' as a plain open so implicitReal opens a new Edge tab when paired, and own.open preserves p.stamp on the returned pane. Ruled out: changing non-mission stamps (e.g. owner_open_app). Watch out: real_browser: false or unpaired add-on still falls back to own pane.
