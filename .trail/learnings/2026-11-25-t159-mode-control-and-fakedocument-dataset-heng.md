---
title: T159 mode control and FakeDocument dataset
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_267c8b91
id: l-c4a2cc34
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/mode.mjs
---

Replaced aux/packages/mission/static/mode.mjs stub and added mode.css, mode.test.mjs, and src/trust/mode.static.test.ts. In FakeElement (src/kanban/fakedom.ts), dataset properties are not reflected into attrs, so attribute selectors like [data-mode=advisor] require setAttribute('data-mode', m) alongside dataset.mode. Also renderModeChip accepts both minion and minionId because sidepanel.mjs passes minionId and resolves missionId asynchronously.
