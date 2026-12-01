---
title: "R82-C3: terminal incremental calls & on-demand result"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_15286925
id: l-ebeef687
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/mission/src/terminal/api.ts
  - aux/packages/mission/src/terminal/toolfeed.ts
  - aux/packages/mission/static/terminal.mjs
  - aux/packages/mission/static/terminal.test.mjs
---

Decided: terminal.mjs polls GET /mission/api/terminal/calls?lite=1&after=<newest call_id> and re-fetches only non-terminal (running/waiting) rows by id; ToolFeed.list({lite:true}) omits result while ToolFeed.get(id) and GET /mission/api/terminal/calls/<id> serve full results on demand when Show result is clicked; appendNewCalls appends new .term-call nodes without rebuilding existing DOM nodes and caps at 200; fixed catastrophic regex backtracking in toolfeed.ts SECRET_TEXT by anchoring key=value with (?<![\w.-]). Ruled out: rebuilding logEl with replaceChildren on every poll or returning full 32 KiB results in list responses. Watch out: when rows (owner commands) are present or mission changes, renderLog still reconciles via callNodes cache; FakeDocument lacks insertBefore/replaceWith so in-place updates mutate entry.replaceChildren.
