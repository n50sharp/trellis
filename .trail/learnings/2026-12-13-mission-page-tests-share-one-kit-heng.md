---
title: Mission page tests share one kit; page source rules sit in one table
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_bae3c153
cost: { minutes: 1, tokens: 1831 }
id: l-fd96ff25
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/test-kit.mjs
  - aux/packages/mission/src/ui/test_kit.static.test.ts
---

## Decided
- Fakes (fetch, host, storage, window, timers, waitFor, DOM) live in aux/packages/mission/static/test-kit.mjs. Import them; do not paste a local copy. A local variant is kept only where the page shape really differs (the minion page DOMs, join, v104-pageui wildcard fetch, startup/v103 interval timers).
- The pure source-rule tests (no HTML sinks, ember tokens, no page background) are one table, POLICIES in aux/packages/mission/src/ui/test_kit.static.test.ts, keeping their old test titles so the sorted title list did not change. A new page module gets a row there.
- makeOperateDom({ second, memory }) is the whole operate.html; makeCanvasDom is only its canvas parts. memory is off by default so the Memory button is not mounted (and fetched) in Operation page tests.

## Tried and ruled out
- Deleting most CSS/HTML source asserts as 'covered by behaviour': the fake DOM has no CSS and builds its own elements, so nothing else checks layout or operate.html. Only the export checks in floating.test.mjs and a repeated memory.mjs loop were covered.
- One all-modules sink test: it adds a new title; rule lines inside mixed tests (team, welcome, goal-check, operate...) stay where their titles name them.

## Watch out
- static/**/*.test.mjs already runs from the package.json glob: a .static.test.ts bridge would run a file twice.
- test-kit.mjs answers an unknown route with a 404; pass { anyGet: true } for pages that need every GET to succeed.
